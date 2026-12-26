"""PostgreSQL-backed session store with device parsing, IP geolocation,
inactivity expiration, and unrecognized device detection.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import threading
import time
import uuid
from typing import Mapping, Optional
from urllib.parse import unquote

import httpx

from ..config import DATA_DIR, SESSION_IDLE_TIMEOUT_SECONDS
from ..db import SessionLocal
from ..models.user import User, UserSession

_LOCK = threading.RLock()
_SESSIONS_PATH = os.path.join(DATA_DIR, "sessions.json")
_GEO_CACHE: dict[str, tuple[float, str, str]] = {}
_GEO_TTL_HIT_S = 6 * 3600
_GEO_TTL_MISS_S = 5 * 60
_LAST_TOUCH_MEM: dict[str, int] = {}
_TOUCH_INTERVAL_MS = 30_000
_UNKNOWN_LOCATIONS = {"", "Unknown", "Unknown location", "Local network"}


def _get_header(headers: Mapping[str, str] | None, name: str) -> str:
    if not headers:
        return ""
    target = name.lower()
    for k, v in headers.items():
        if str(k).lower() == target and v:
            return str(v).strip()
    return ""


def parse_device_info(
    user_agent: str | None,
    headers: Mapping[str, str] | None = None,
) -> tuple[str, str]:
    """Return (readable_device_label, device_type) where device_type is
    one of 'desktop', 'mobile', or 'tablet'.
    """
    ua = (user_agent or "").strip()
    if not ua:
        return "Web browser", "desktop"

    lower = ua.lower()
    sec_ch_mobile = _get_header(headers, "sec-ch-ua-mobile")
    sec_ch_platform = _get_header(headers, "sec-ch-ua-platform").strip('"').strip()

    if "edg/" in lower or "edga/" in lower or "edgios/" in lower:
        browser = "Edge"
    elif "opr/" in lower or "opera" in lower:
        browser = "Opera"
    elif "samsungbrowser/" in lower:
        browser = "Samsung Internet"
    elif "fxios/" in lower or "firefox/" in lower:
        browser = "Firefox"
    elif "crios/" in lower or ("chrome/" in lower and "chromium" not in lower):
        browser = "Chrome"
    elif "safari/" in lower:
        browser = "Safari"
    else:
        browser = "Browser"

    if "iphone" in lower:
        os_name, device_type = "iPhone", "mobile"
    elif "ipad" in lower:
        os_name, device_type = "iPad", "tablet"
    elif "android" in lower:
        if "mobile" in lower or sec_ch_mobile == "?1":
            os_name, device_type = "Android phone", "mobile"
        else:
            os_name, device_type = "Android tablet", "tablet"
    elif "windows" in lower:
        os_name, device_type = "Windows", "desktop"
    elif "cros" in lower:
        os_name, device_type = "ChromeOS", "desktop"
    elif "mac os x" in lower or "macintosh" in lower:
        os_name, device_type = "macOS", "desktop"
    elif "linux" in lower:
        os_name, device_type = "Linux", "desktop"
    elif sec_ch_platform:
        os_name = sec_ch_platform
        device_type = "mobile" if sec_ch_mobile == "?1" else "desktop"
    else:
        os_name = "Unknown OS"
        device_type = "mobile" if sec_ch_mobile == "?1" else "desktop"

    return f"{browser} on {os_name}", device_type


def parse_device(user_agent: str | None) -> str:
    """Turn a raw User-Agent header into a readable device label."""
    label, _ = parse_device_info(user_agent)
    return label


def extract_client_ip(
    headers: Mapping[str, str] | None,
    client_host: str | None,
) -> str:
    """Extract the best available client IP from proxy headers or socket."""
    cf_ip = _get_header(headers, "cf-connecting-ip")
    if cf_ip:
        return cf_ip
    real_ip = _get_header(headers, "x-real-ip")
    if real_ip:
        return real_ip
    forwarded = _get_header(headers, "x-forwarded-for")
    if forwarded:
        first = forwarded.split(",")[0].strip()
        if first:
            return first
    if client_host and client_host.strip():
        return client_host.strip()
    return "Unknown"


def _is_private_or_loopback(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip.strip())
    except ValueError:
        return True
    return (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_reserved
        or addr.is_unspecified
    )


def _format_location(*parts: str | None) -> str:
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw in parts:
        if not raw:
            continue
        val = unquote(str(raw)).strip()
        if not val:
            continue
        key = val.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(val)
    return ", ".join(cleaned)


def resolve_location(
    ip: str,
    headers: Mapping[str, str] | None = None,
) -> tuple[str, str]:
    """Resolve (location_label, display_ip) from proxy geo headers or IP lookup."""
    safe_ip = (ip or "Unknown").strip() or "Unknown"

    vercel_loc = _format_location(
        _get_header(headers, "x-vercel-ip-city"),
        _get_header(headers, "x-vercel-ip-country-region"),
        _get_header(headers, "x-vercel-ip-country"),
    )
    if vercel_loc:
        return vercel_loc, safe_ip

    cf_loc = _format_location(
        _get_header(headers, "cf-ipcity"),
        _get_header(headers, "cf-region"),
        _get_header(headers, "cf-ipcountry"),
    )
    if cf_loc:
        return cf_loc, safe_ip

    is_local = _is_private_or_loopback(safe_ip)
    cache_key = "__local__" if is_local else safe_ip
    now = time.time()

    with _LOCK:
        cached = _GEO_CACHE.get(cache_key)
        if cached and cached[0] > now:
            return cached[1], (cached[2] if is_local else safe_ip)

    loc = ""
    resolved_ip = safe_ip

    # Primary provider: ipwho.is (supports HTTPS without API key)
    try:
        url = "https://ipwho.is/" if is_local else f"https://ipwho.is/{safe_ip}"
        resp = httpx.get(url, timeout=2.5)
        if resp.status_code == 200:
            data = resp.json()
            if isinstance(data, dict) and data.get("success") is True:
                loc = _format_location(
                    data.get("city"),
                    data.get("region"),
                    data.get("country"),
                )
                if is_local:
                    q_ip = str(data.get("ip") or "").strip()
                    if q_ip:
                        resolved_ip = q_ip
    except Exception:
        pass

    # Fallback provider: ip-api.com
    if not loc:
        try:
            target = "" if is_local else safe_ip
            url = f"http://ip-api.com/json/{target}?fields=status,country,regionName,city,query"
            resp = httpx.get(url, timeout=2.5)
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict) and data.get("status") == "success":
                    loc = _format_location(
                        data.get("city"),
                        data.get("regionName"),
                        data.get("country"),
                    )
                    if is_local:
                        q_ip = str(data.get("query") or "").strip()
                        if q_ip:
                            resolved_ip = q_ip
        except Exception:
            pass

    if loc:
        with _LOCK:
            _GEO_CACHE[cache_key] = (now + _GEO_TTL_HIT_S, loc, resolved_ip)
        return loc, (resolved_ip if is_local else safe_ip)

    fallback_loc = "Local network" if is_local else "Unknown location"
    with _LOCK:
        _GEO_CACHE[cache_key] = (now + _GEO_TTL_MISS_S, fallback_loc, safe_ip)
    return fallback_loc, safe_ip


def _device_fingerprint(user_agent: Optional[str]) -> str:
    device = parse_device(user_agent)
    raw = f"{device}|{(user_agent or '').strip()[:160]}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def migrate_legacy_json_sessions() -> int:
    """Copy active non-expired sessions and revokedBefore cutoffs from
    legacy data/sessions.json into PostgreSQL.
    """
    if not os.path.exists(_SESSIONS_PATH):
        return 0
    try:
        with open(_SESSIONS_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return 0
    except Exception:
        return 0

    now_ms = int(time.time() * 1000)
    idle_limit_ms = SESSION_IDLE_TIMEOUT_SECONDS * 1000
    migrated = 0

    with SessionLocal() as db:
        raw_sessions = data.get("sessions") or []
        if isinstance(raw_sessions, list):
            for s in raw_sessions:
                if not isinstance(s, dict):
                    continue
                sid = str(s.get("id") or "").strip()
                user_id = str(s.get("userId") or "").strip()
                if not sid or not user_id or s.get("revoked"):
                    continue
                created_at = int(s.get("createdAt") or now_ms)
                last_active = int(s.get("lastActiveAt") or created_at)
                if last_active and (now_ms - last_active) > idle_limit_ms:
                    continue
                exists = db.query(UserSession.id).filter(UserSession.id == sid).first()
                if exists:
                    continue
                ua = str(s.get("userAgent") or "")[:240]
                device_label, device_type = parse_device_info(ua)
                ip_val = str(s.get("ip") or "Unknown")
                db.add(
                    UserSession(
                        id=sid,
                        user_id=user_id,
                        device=str(s.get("device") or device_label),
                        device_type=device_type,
                        fingerprint=str(s.get("fingerprint") or _device_fingerprint(ua)),
                        user_agent=ua,
                        ip=ip_val,
                        location="Unknown location",
                        created_at=created_at,
                        last_active_at=last_active,
                        revoked=False,
                    )
                )
                migrated += 1

        revoked_before = data.get("revokedBefore") or {}
        if isinstance(revoked_before, dict):
            for uid, ts in revoked_before.items():
                try:
                    cutoff = int(ts)
                except (TypeError, ValueError):
                    continue
                if cutoff <= 0:
                    continue
                user = db.query(User).filter(User.id == str(uid)).first()
                if user and (
                    user.sessions_revoked_before is None
                    or cutoff > int(user.sessions_revoked_before)
                ):
                    user.sessions_revoked_before = cutoff

        db.commit()
    return migrated


def create_session(
    user_id: str,
    user_agent: Optional[str] = None,
    ip: Optional[str] = None,
    headers: Mapping[str, str] | None = None,
) -> tuple[dict, bool]:
    """Create a new PostgreSQL session and return (session_dict, is_unrecognized_device)."""
    now_ms = int(time.time() * 1000)
    device, device_type = parse_device_info(user_agent, headers)
    fp = _device_fingerprint(user_agent)
    location, display_ip = resolve_location(ip or "Unknown", headers)
    sid = UserSession.new_id()

    is_new_device = False
    with SessionLocal() as db:
        prior_count = db.query(UserSession.id).filter(UserSession.user_id == user_id).count()
        if prior_count > 0:
            fp_seen = (
                db.query(UserSession.id)
                .filter(UserSession.user_id == user_id, UserSession.fingerprint == fp)
                .first()
            )
            if fp_seen is None:
                is_new_device = True

        row = UserSession(
            id=sid,
            user_id=user_id,
            device=device,
            device_type=device_type,
            fingerprint=fp,
            user_agent=(user_agent or "")[:240],
            ip=display_ip,
            location=location,
            created_at=now_ms,
            last_active_at=now_ms,
            revoked=False,
        )
        db.add(row)
        db.commit()

        # Prune only old revoked rows (never drop active sessions).
        revoked_rows = (
            db.query(UserSession.id)
            .filter(UserSession.user_id == user_id, UserSession.revoked == True)
            .order_by(UserSession.last_active_at.desc())
            .all()
        )
        if len(revoked_rows) > 50:
            drop_ids = [r[0] for r in revoked_rows[50:]]
            db.query(UserSession).filter(UserSession.id.in_(drop_ids)).delete(
                synchronize_session=False
            )
            db.commit()

    record = {
        "id": sid,
        "userId": user_id,
        "device": device,
        "deviceType": device_type,
        "location": location,
        "ip": display_ip,
        "createdAt": now_ms,
        "lastActiveAt": now_ms,
    }
    return record, is_new_device


def touch_session(session_id: Optional[str]) -> None:
    if not session_id:
        return
    now_ms = int(time.time() * 1000)
    with _LOCK:
        last = _LAST_TOUCH_MEM.get(session_id, 0)
        if now_ms - last <= _TOUCH_INTERVAL_MS:
            return
        _LAST_TOUCH_MEM[session_id] = now_ms

    try:
        with SessionLocal() as db:
            db.query(UserSession).filter(
                UserSession.id == session_id,
                UserSession.revoked == False,
            ).update({"last_active_at": now_ms}, synchronize_session=False)
            db.commit()
    except Exception:
        with _LOCK:
            _LAST_TOUCH_MEM.pop(session_id, None)


def list_sessions(
    user_id: str,
    current_sid: Optional[str] = None,
    current_headers: Mapping[str, str] | None = None,
) -> list[dict]:
    now_ms = int(time.time() * 1000)
    idle_limit_ms = SESSION_IDLE_TIMEOUT_SECONDS * 1000
    active: list[dict] = []

    with SessionLocal() as db:
        rows = (
            db.query(UserSession)
            .filter(UserSession.user_id == user_id, UserSession.revoked == False)
            .all()
        )
        dirty = False
        for row in rows:
            last_active = int(row.last_active_at or row.created_at or 0)
            if last_active and (now_ms - last_active) > idle_limit_ms:
                row.revoked = True
                dirty = True
                continue

            is_current = bool(current_sid and row.id == current_sid)
            loc = (row.location or "").strip()
            ip_val = (row.ip or "Unknown").strip() or "Unknown"

            if loc in _UNKNOWN_LOCATIONS:
                new_loc, new_ip = resolve_location(
                    ip_val,
                    current_headers if is_current else None,
                )
                if new_loc and new_loc != loc:
                    row.location = new_loc
                    loc = new_loc
                    dirty = True
                if new_ip and new_ip != ip_val and _is_private_or_loopback(ip_val):
                    row.ip = new_ip
                    ip_val = new_ip
                    dirty = True

            dtype = row.device_type if row.device_type in ("desktop", "mobile", "tablet") else "desktop"
            active.append(
                {
                    "id": row.id,
                    "device": row.device or "Web browser",
                    "deviceType": dtype,
                    "location": loc or "Unknown location",
                    "ip": ip_val,
                    "createdAt": int(row.created_at or 0),
                    "lastActiveAt": last_active,
                    "current": is_current,
                }
            )
        if dirty:
            db.commit()

    active.sort(key=lambda item: (not item["current"], -item["lastActiveAt"]))
    return active


def revoke_session(user_id: str, session_id: str) -> bool:
    with SessionLocal() as db:
        row = (
            db.query(UserSession)
            .filter(UserSession.user_id == user_id, UserSession.id == session_id)
            .first()
        )
        if not row:
            return False
        row.revoked = True
        db.commit()
    with _LOCK:
        _LAST_TOUCH_MEM.pop(session_id, None)
    return True


def revoke_all_sessions(user_id: str) -> int:
    now_s = int(time.time())
    with SessionLocal() as db:
        active_rows = (
            db.query(UserSession)
            .filter(UserSession.user_id == user_id, UserSession.revoked == False)
            .all()
        )
        count = len(active_rows)
        revoked_ids = [r.id for r in active_rows]
        for row in active_rows:
            row.revoked = True
        user = db.query(User).filter(User.id == user_id).first()
        if user:
            user.sessions_revoked_before = now_s
        db.commit()

    with _LOCK:
        for sid in revoked_ids:
            _LAST_TOUCH_MEM.pop(sid, None)
    return count


def validate_session(user_id: str, session_id: Optional[str], iat: int) -> tuple[bool, str]:
    """Validate token/session state and enforce inactivity timeout.

    Returns (True, "") when active, or (False, reason) when revoked or expired.
    """
    now_ms = int(time.time() * 1000)
    idle_limit_ms = SESSION_IDLE_TIMEOUT_SECONDS * 1000

    with SessionLocal() as db:
        if session_id:
            row = (
                db.query(UserSession)
                .filter(UserSession.id == session_id, UserSession.user_id == user_id)
                .first()
            )
            if row is not None:
                if row.revoked:
                    return False, "This session has been signed out. Please sign in again."
                last_active = int(row.last_active_at or row.created_at or 0)
                if last_active and (now_ms - last_active) > idle_limit_ms:
                    row.revoked = True
                    db.commit()
                    return False, "Your session expired due to inactivity. Please sign in again."
                return True, ""

        # Legacy token (no sid) or session row not found in DB: check user cutoff.
        cutoff_val = (
            db.query(User.sessions_revoked_before)
            .filter(User.id == user_id)
            .scalar()
        )
        if cutoff_val is not None and iat <= int(cutoff_val):
            return False, "This session has been signed out. Please sign in again."

    return True, ""


def is_token_valid(user_id: str, session_id: Optional[str], iat: int) -> bool:
    ok, _ = validate_session(user_id, session_id, iat)
    return ok
