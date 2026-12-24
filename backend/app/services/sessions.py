"""Server-side session store with inactivity expiration & unrecognized device detection."""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
import uuid
from typing import Optional

from ..config import DATA_DIR, SESSION_IDLE_TIMEOUT_SECONDS

_LOCK = threading.RLock()
_SESSIONS_PATH = os.path.join(DATA_DIR, "sessions.json")


def _load() -> dict:
    try:
        with open(_SESSIONS_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            data.setdefault("sessions", [])
            data.setdefault("revokedBefore", {})
            data.setdefault("knownDevices", {})
            return data
    except Exception:
        pass
    return {"sessions": [], "revokedBefore": {}, "knownDevices": {}}


def _save(data: dict) -> None:
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        tmp = f"{_SESSIONS_PATH}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
        os.replace(tmp, _SESSIONS_PATH)
    except Exception:
        pass


def parse_device(user_agent: str | None) -> str:
    """Turn a raw User-Agent header into a readable device label."""
    ua = (user_agent or "").strip()
    if not ua:
        return "Web browser"

    lower = ua.lower()
    if "edg/" in lower or "edge/" in lower:
        browser = "Edge"
    elif "opr/" in lower or "opera" in lower:
        browser = "Opera"
    elif "firefox/" in lower:
        browser = "Firefox"
    elif "chrome/" in lower and "chromium" not in lower:
        browser = "Chrome"
    elif "safari/" in lower:
        browser = "Safari"
    else:
        browser = "Browser"

    if "iphone" in lower:
        os_name = "iPhone"
    elif "ipad" in lower:
        os_name = "iPad"
    elif "android" in lower:
        os_name = "Android"
    elif "windows" in lower:
        os_name = "Windows"
    elif "mac os x" in lower or "macintosh" in lower:
        os_name = "macOS"
    elif "linux" in lower:
        os_name = "Linux"
    else:
        os_name = "Unknown OS"

    return f"{browser} on {os_name}"


def _device_fingerprint(user_agent: Optional[str]) -> str:
    device = parse_device(user_agent)
    raw = f"{device}|{(user_agent or '').strip()[:160]}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def create_session(
    user_id: str,
    user_agent: Optional[str] = None,
    ip: Optional[str] = None,
) -> tuple[dict, bool]:
    """Create a new server-side session and return (session_record, is_unrecognized_device)."""
    now_ms = int(time.time() * 1000)
    device = parse_device(user_agent)
    fp = _device_fingerprint(user_agent)
    record = {
        "id": f"sess_{uuid.uuid4().hex[:10]}",
        "userId": user_id,
        "device": device,
        "fingerprint": fp,
        "userAgent": (user_agent or "")[:240],
        "ip": ip or "Unknown",
        "createdAt": now_ms,
        "lastActiveAt": now_ms,
        "revoked": False,
    }
    is_new_device = False
    with _LOCK:
        data = _load()
        known = list(data["knownDevices"].get(user_id) or [])
        if known and fp not in known:
            is_new_device = True
        if fp not in known:
            known.append(fp)
            data["knownDevices"][user_id] = known[-25:]

        data["sessions"].append(record)
        user_sessions = [s for s in data["sessions"] if s.get("userId") == user_id]
        if len(user_sessions) > 30:
            drop_ids = {s["id"] for s in user_sessions[:-30]}
            data["sessions"] = [s for s in data["sessions"] if s.get("id") not in drop_ids]
        _save(data)
    return record, is_new_device


def touch_session(session_id: Optional[str]) -> None:
    if not session_id:
        return
    with _LOCK:
        data = _load()
        changed = False
        now_ms = int(time.time() * 1000)
        for s in data["sessions"]:
            if s.get("id") == session_id and not s.get("revoked"):
                if now_ms - int(s.get("lastActiveAt") or 0) > 30_000:
                    s["lastActiveAt"] = now_ms
                    changed = True
                break
        if changed:
            _save(data)


def list_sessions(user_id: str, current_sid: Optional[str] = None) -> list[dict]:
    now_ms = int(time.time() * 1000)
    idle_limit_ms = SESSION_IDLE_TIMEOUT_SECONDS * 1000
    with _LOCK:
        data = _load()
        active = []
        changed = False
        for s in data["sessions"]:
            if s.get("userId") != user_id or s.get("revoked"):
                continue
            last_active = int(s.get("lastActiveAt") or s.get("createdAt") or 0)
            if last_active and (now_ms - last_active) > idle_limit_ms:
                s["revoked"] = True
                changed = True
                continue
            active.append(
                {
                    "id": s["id"],
                    "device": s.get("device") or "Web browser",
                    "ip": s.get("ip") or "Unknown",
                    "createdAt": int(s.get("createdAt") or 0),
                    "lastActiveAt": last_active,
                    "current": bool(current_sid and s["id"] == current_sid),
                }
            )
        if changed:
            _save(data)
    active.sort(key=lambda item: (not item["current"], -item["lastActiveAt"]))
    return active


def revoke_session(user_id: str, session_id: str) -> bool:
    with _LOCK:
        data = _load()
        found = False
        for s in data["sessions"]:
            if s.get("userId") == user_id and s.get("id") == session_id:
                s["revoked"] = True
                found = True
                break
        if found:
            _save(data)
        return found


def revoke_all_sessions(user_id: str) -> int:
    now_s = int(time.time())
    with _LOCK:
        data = _load()
        count = 0
        for s in data["sessions"]:
            if s.get("userId") == user_id and not s.get("revoked"):
                s["revoked"] = True
                count += 1
        data["revokedBefore"][user_id] = now_s
        _save(data)
        return count


def validate_session(user_id: str, session_id: Optional[str], iat: int) -> tuple[bool, str]:
    """Validate token/session state and enforce inactivity timeout.

    Returns (True, "") when active, or (False, reason) when revoked or expired.
    """
    now_ms = int(time.time() * 1000)
    idle_limit_ms = SESSION_IDLE_TIMEOUT_SECONDS * 1000
    with _LOCK:
        data = _load()
        cutoff = int(data.get("revokedBefore", {}).get(user_id) or 0)
        if cutoff and iat < cutoff:
            return False, "This session has been signed out. Please sign in again."
        if session_id:
            for s in data["sessions"]:
                if s.get("id") == session_id:
                    if s.get("revoked"):
                        return False, "This session has been signed out. Please sign in again."
                    last_active = int(s.get("lastActiveAt") or s.get("createdAt") or 0)
                    if last_active and (now_ms - last_active) > idle_limit_ms:
                        s["revoked"] = True
                        _save(data)
                        return False, "Your session expired due to inactivity. Please sign in again."
                    return True, ""
    return True, ""


def is_token_valid(user_id: str, session_id: Optional[str], iat: int) -> bool:
    ok, _ = validate_session(user_id, session_id, iat)
    return ok
