"""WebAuthn / Passkey credential & challenge store for device-bound sign-in.

Backed by PostgreSQL (`passkey_credentials` and shared `ephemeral_tokens`) so
passkey registration and login work across multiple workers and backend instances.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import threading
import time
from typing import Optional

from sqlalchemy.orm import Session

from .. import db as db_module
from ..config import DATA_DIR
from ..models.user import PasskeyCredential
from . import ephemeral_store

_LOCK = threading.RLock()
_PASSKEYS_PATH = os.path.join(DATA_DIR, "passkeys.json")
_CHALLENGE_TTL_S = 300  # 5 minutes
_CHALLENGE_NS = "passkey_challenge"


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _load_json() -> list[dict]:
    try:
        with open(_PASSKEYS_PATH, "r", encoding="utf-8") as fh:
            rows = json.load(fh)
        return rows if isinstance(rows, list) else []
    except Exception:
        return []


def _save_json(rows: list[dict]) -> None:
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        tmp = f"{_PASSKEYS_PATH}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(rows, fh, indent=2)
        os.replace(tmp, _PASSKEYS_PATH)
    except Exception:
        pass


def _row_to_dict(row: PasskeyCredential) -> dict:
    try:
        transports = json.loads(row.transports_json or "[]")
        if not isinstance(transports, list):
            transports = []
    except Exception:
        transports = []
    return {
        "credentialId": row.credential_id,
        "userId": row.user_id,
        "publicKey": row.public_key or "",
        "device": row.device or "Web browser",
        "transports": transports,
        "createdAt": int(row.created_at or 0),
        "lastUsedAt": int(row.last_used_at or 0),
    }


def issue_challenge(
    kind: str,
    user_id: Optional[str] = None,
    *,
    db: Session | None = None,
) -> str:
    challenge = _b64url(secrets.token_bytes(32))
    ephemeral_store.put(
        _CHALLENGE_NS,
        challenge,
        {"kind": kind, "userId": user_id},
        _CHALLENGE_TTL_S,
        db=db,
    )
    return challenge


def consume_challenge(
    challenge: str,
    expected_kind: str,
    expected_user_id: Optional[str] = None,
    *,
    db: Session | None = None,
) -> bool:
    entry = ephemeral_store.pop(_CHALLENGE_NS, challenge, db=db)
    if not entry:
        return False
    if entry.get("kind") != expected_kind:
        return False
    if expected_user_id and entry.get("userId") != expected_user_id:
        return False
    return True


def list_user_passkeys(user_id: str, *, db: Session | None = None) -> list[dict]:
    def _run(session: Session) -> list[dict]:
        rows = (
            session.query(PasskeyCredential)
            .filter(PasskeyCredential.user_id == user_id)
            .all()
        )
        return [_row_to_dict(r) for r in rows]

    try:
        if db is not None:
            return _run(db)
        with db_module.SessionLocal() as session:
            return _run(session)
    except Exception:
        pass
    with _LOCK:
        return [row for row in _load_json() if row.get("userId") == user_id]


def find_by_credential_id(
    credential_id: str,
    *,
    db: Session | None = None,
) -> Optional[dict]:
    def _run(session: Session) -> Optional[dict]:
        row = (
            session.query(PasskeyCredential)
            .filter(PasskeyCredential.credential_id == credential_id)
            .first()
        )
        return _row_to_dict(row) if row is not None else None

    try:
        if db is not None:
            return _run(db)
        with db_module.SessionLocal() as session:
            return _run(session)
    except Exception:
        pass
    with _LOCK:
        for row in _load_json():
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
    db: Session | None = None,
) -> dict:
    now_ms = int(time.time() * 1000)
    transports_list = transports or []
    record = {
        "credentialId": credential_id,
        "userId": user_id,
        "publicKey": public_key,
        "device": device,
        "transports": transports_list,
        "createdAt": now_ms,
        "lastUsedAt": now_ms,
    }

    def _run(session: Session) -> dict:
        row = (
            session.query(PasskeyCredential)
            .filter(PasskeyCredential.credential_id == credential_id)
            .first()
        )
        if row is None:
            row = PasskeyCredential(
                credential_id=credential_id,
                user_id=user_id,
                public_key=public_key,
                device=device,
                transports_json=json.dumps(transports_list),
                created_at=now_ms,
                last_used_at=now_ms,
            )
            session.add(row)
        else:
            row.user_id = user_id
            row.public_key = public_key
            row.device = device
            row.transports_json = json.dumps(transports_list)
            row.last_used_at = now_ms
        session.commit()
        session.refresh(row)
        return _row_to_dict(row)

    try:
        if db is not None:
            return _run(db)
        with db_module.SessionLocal() as session:
            return _run(session)
    except Exception:
        pass
    with _LOCK:
        rows = [r for r in _load_json() if r.get("credentialId") != credential_id]
        rows.append(record)
        _save_json(rows)
    return record


def touch_passkey(credential_id: str, *, db: Session | None = None) -> None:
    now_ms = int(time.time() * 1000)

    def _run(session: Session) -> None:
        row = (
            session.query(PasskeyCredential)
            .filter(PasskeyCredential.credential_id == credential_id)
            .first()
        )
        if row is not None:
            row.last_used_at = now_ms
            session.commit()

    try:
        if db is not None:
            _run(db)
        else:
            with db_module.SessionLocal() as session:
                _run(session)
        return
    except Exception:
        pass
    with _LOCK:
        rows = _load_json()
        changed = False
        for row in rows:
            if row.get("credentialId") == credential_id:
                row["lastUsedAt"] = now_ms
                changed = True
                break
        if changed:
            _save_json(rows)


def migrate_legacy_passkeys() -> int:
    """Copy legacy data/passkeys.json rows into passkey_credentials without overwriting DB rows."""
    with _LOCK:
        legacy = _load_json()
    if not legacy:
        return 0
    migrated = 0
    with db_module.SessionLocal() as session:
        for item in legacy:
            cred_id = str(item.get("credentialId") or "").strip()
            user_id = str(item.get("userId") or "").strip()
            if not cred_id or not user_id:
                continue
            existing = (
                session.query(PasskeyCredential)
                .filter(PasskeyCredential.credential_id == cred_id)
                .first()
            )
            if existing is not None:
                continue
            transports = item.get("transports") if isinstance(item.get("transports"), list) else []
            now_ms = int(time.time() * 1000)
            session.add(
                PasskeyCredential(
                    credential_id=cred_id,
                    user_id=user_id,
                    public_key=str(item.get("publicKey") or ""),
                    device=str(item.get("device") or "Web browser"),
                    transports_json=json.dumps(transports),
                    created_at=int(item.get("createdAt") or now_ms),
                    last_used_at=int(item.get("lastUsedAt") or now_ms),
                )
            )
            migrated += 1
        if migrated:
            session.commit()
    return migrated
