"""Shared PostgreSQL-backed TTL key-value store for ephemeral auth state.

Allows OTPs, magic links, OAuth CSRF states, GitHub handoff codes, deactivation
tokens, and WebAuthn challenges to work seamlessly across multiple Uvicorn
workers and horizontally scaled backend instances behind a load balancer.

Falls back to a process-local dictionary only when the database is unavailable.
"""

from __future__ import annotations

import json
import threading
import time
from typing import Optional

from sqlalchemy.orm import Session

from .. import db as db_module
from ..models.user import EphemeralToken

_LOCK = threading.RLock()
_MEM_FALLBACK: dict[tuple[str, str], tuple[str, int]] = {}


def _now_ms() -> int:
    return int(time.time() * 1000)


def _prune_mem(now_ms: int) -> None:
    expired = [k for k, (_, exp) in _MEM_FALLBACK.items() if exp <= now_ms]
    for k in expired:
        _MEM_FALLBACK.pop(k, None)


def put(
    namespace: str,
    key: str,
    payload: dict,
    ttl_seconds: float,
    *,
    db: Session | None = None,
) -> None:
    now_ms = _now_ms()
    expires_at = now_ms + max(1, int(ttl_seconds * 1000))
    raw_json = json.dumps(payload)

    def _run(session: Session) -> None:
        session.query(EphemeralToken).filter(
            EphemeralToken.namespace == namespace,
            EphemeralToken.expires_at <= now_ms,
        ).delete(synchronize_session=False)
        row = (
            session.query(EphemeralToken)
            .filter(EphemeralToken.namespace == namespace, EphemeralToken.key == key)
            .first()
        )
        if row is None:
            session.add(
                EphemeralToken(
                    namespace=namespace,
                    key=key,
                    payload_json=raw_json,
                    expires_at=expires_at,
                    created_at=now_ms,
                )
            )
        else:
            row.payload_json = raw_json
            row.expires_at = expires_at
            row.created_at = now_ms
        session.commit()

    try:
        if db is not None:
            _run(db)
        else:
            with db_module.SessionLocal() as session:
                _run(session)
        return
    except Exception:
        if db is not None:
            try:
                db.rollback()
            except Exception:
                pass
    with _LOCK:
        _prune_mem(now_ms)
        _MEM_FALLBACK[(namespace, key)] = (raw_json, expires_at)


def get(
    namespace: str,
    key: str,
    *,
    db: Session | None = None,
) -> Optional[dict]:
    now_ms = _now_ms()

    def _run(session: Session) -> Optional[dict]:
        row = (
            session.query(EphemeralToken)
            .filter(EphemeralToken.namespace == namespace, EphemeralToken.key == key)
            .first()
        )
        if row is None:
            return None
        if int(row.expires_at or 0) <= now_ms:
            session.delete(row)
            session.commit()
            return None
        return json.loads(row.payload_json or "{}")

    try:
        if db is not None:
            return _run(db)
        with db_module.SessionLocal() as session:
            return _run(session)
    except Exception:
        if db is not None:
            try:
                db.rollback()
            except Exception:
                pass
    with _LOCK:
        _prune_mem(now_ms)
        entry = _MEM_FALLBACK.get((namespace, key))
        if not entry:
            return None
        raw_json, expires_at = entry
        if expires_at <= now_ms:
            _MEM_FALLBACK.pop((namespace, key), None)
            return None
        try:
            return json.loads(raw_json)
        except Exception:
            return None


def pop(
    namespace: str,
    key: str,
    *,
    db: Session | None = None,
) -> Optional[dict]:
    now_ms = _now_ms()

    def _run(session: Session) -> Optional[dict]:
        row = (
            session.query(EphemeralToken)
            .filter(EphemeralToken.namespace == namespace, EphemeralToken.key == key)
            .first()
        )
        if row is None:
            return None
        expires_at = int(row.expires_at or 0)
        raw_json = row.payload_json or "{}"
        session.delete(row)
        session.commit()
        if expires_at <= now_ms:
            return None
        return json.loads(raw_json)

    try:
        if db is not None:
            return _run(db)
        with db_module.SessionLocal() as session:
            return _run(session)
    except Exception:
        if db is not None:
            try:
                db.rollback()
            except Exception:
                pass
    with _LOCK:
        _prune_mem(now_ms)
        entry = _MEM_FALLBACK.pop((namespace, key), None)
        if not entry:
            return None
        raw_json, expires_at = entry
        if expires_at <= now_ms:
            return None
        try:
            return json.loads(raw_json)
        except Exception:
            return None


def delete(
    namespace: str,
    key: str,
    *,
    db: Session | None = None,
) -> None:
    def _run(session: Session) -> None:
        session.query(EphemeralToken).filter(
            EphemeralToken.namespace == namespace,
            EphemeralToken.key == key,
        ).delete(synchronize_session=False)
        session.commit()

    try:
        if db is not None:
            _run(db)
        else:
            with db_module.SessionLocal() as session:
                _run(session)
    except Exception:
        if db is not None:
            try:
                db.rollback()
            except Exception:
                pass
    with _LOCK:
        _MEM_FALLBACK.pop((namespace, key), None)


def prune_expired() -> int:
    now_ms = _now_ms()
    removed = 0
    try:
        with db_module.SessionLocal() as session:
            removed = (
                session.query(EphemeralToken)
                .filter(EphemeralToken.expires_at <= now_ms)
                .delete(synchronize_session=False)
            )
            session.commit()
    except Exception:
        pass
    with _LOCK:
        _prune_mem(now_ms)
    return int(removed or 0)
