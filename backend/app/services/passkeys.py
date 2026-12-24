"""WebAuthn / Passkey credential & challenge store for device-bound sign-in."""

from __future__ import annotations

import base64
import json
import os
import secrets
import threading
import time
from typing import Optional

from ..config import DATA_DIR

_LOCK = threading.RLock()
_PASSKEYS_PATH = os.path.join(DATA_DIR, "passkeys.json")
_CHALLENGE_TTL_S = 300  # 5 minutes

# Ephemeral challenges: challenge_b64 -> { userId, kind ("register"|"login"), expiresAt }
_CHALLENGES: dict[str, dict] = {}


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _load() -> list[dict]:
    try:
        with open(_PASSKEYS_PATH, "r", encoding="utf-8") as fh:
            rows = json.load(fh)
        return rows if isinstance(rows, list) else []
    except Exception:
        return []


def _save(rows: list[dict]) -> None:
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        tmp = f"{_PASSKEYS_PATH}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(rows, fh, indent=2)
        os.replace(tmp, _PASSKEYS_PATH)
    except Exception:
        pass


def _prune_challenges() -> None:
    now = time.time()
    expired = [k for k, v in _CHALLENGES.items() if v.get("expiresAt", 0) < now]
    for k in expired:
        _CHALLENGES.pop(k, None)


def issue_challenge(kind: str, user_id: Optional[str] = None) -> str:
    challenge = _b64url(secrets.token_bytes(32))
    with _LOCK:
        _prune_challenges()
        _CHALLENGES[challenge] = {
            "kind": kind,
            "userId": user_id,
            "expiresAt": time.time() + _CHALLENGE_TTL_S,
        }
    return challenge


def consume_challenge(challenge: str, expected_kind: str, expected_user_id: Optional[str] = None) -> bool:
    with _LOCK:
        _prune_challenges()
        entry = _CHALLENGES.pop(challenge, None)
    if not entry:
        return False
    if entry.get("kind") != expected_kind:
        return False
    if expected_user_id and entry.get("userId") != expected_user_id:
        return False
    return True


def list_user_passkeys(user_id: str) -> list[dict]:
    with _LOCK:
        return [row for row in _load() if row.get("userId") == user_id]


def find_by_credential_id(credential_id: str) -> Optional[dict]:
    with _LOCK:
        for row in _load():
            if row.get("credentialId") == credential_id:
                return row
    return None


def save_passkey(
    *,
    user_id: str,
    credential_id: str,
    public_key: str,
    device: str,
    transports: list[str] | None = None,
) -> dict:
    now_ms = int(time.time() * 1000)
    record = {
        "credentialId": credential_id,
        "userId": user_id,
        "publicKey": public_key,
        "device": device,
        "transports": transports or [],
        "createdAt": now_ms,
        "lastUsedAt": now_ms,
    }
    with _LOCK:
        rows = [r for r in _load() if r.get("credentialId") != credential_id]
        rows.append(record)
        _save(rows)
    return record


def touch_passkey(credential_id: str) -> None:
    with _LOCK:
        rows = _load()
        changed = False
        for row in rows:
            if row.get("credentialId") == credential_id:
                row["lastUsedAt"] = int(time.time() * 1000)
                changed = True
                break
        if changed:
            _save(rows)
