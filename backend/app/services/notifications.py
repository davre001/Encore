"""In-app notifications service backed by PostgreSQL.

Covers:
  - Non-OTP email notifications (unrecognized device login alerts, post reviews)
  - Live engagement alerts (new views, likes, and comments on published Shorts)
  - Post-threshold video status reviews (hit / mid / flop once the window passes)

OTP, password reset, magic link, and deactivation security codes are never
stored as in-app notifications.
"""

from __future__ import annotations

import logging
import time
from typing import Optional

from sqlalchemy.orm import Session

from ..db import SessionLocal
from ..models.user import Notification

logger = logging.getLogger("encore.notifications")


def serialize_notification(row: Notification) -> dict:
    return {
        "id": row.id,
        "kind": row.kind,
        "title": row.title,
        "body": row.body or "",
        "href": row.href,
        "read": row.read_at is not None,
        "createdAt": int(row.created_at or 0),
    }


def _short_title(title: Optional[str], max_len: int = 48) -> str:
    clean = (title or "Your Short").strip() or "Your Short"
    if len(clean) <= max_len:
        return clean
    return clean[: max_len - 1].rstrip() + "..."


def _plural(count: int, singular: str) -> str:
    return f"+{count:,} new {singular if count == 1 else singular + 's'}"


def create_notification(
    user_id: Optional[str],
    *,
    kind: str,
    title: str,
    body: str,
    href: Optional[str] = None,
    dedupe_key: Optional[str] = None,
    db: Optional[Session] = None,
) -> Optional[Notification]:
    if not user_id:
        return None

    def _insert(session: Session) -> Optional[Notification]:
        if dedupe_key:
            exists = (
                session.query(Notification.id)
                .filter(
                    Notification.user_id == user_id,
                    Notification.dedupe_key == dedupe_key,
                )
                .first()
            )
            if exists:
                return None

        row = Notification(
            id=Notification.new_id(),
            user_id=user_id,
            kind=kind,
            title=title[:200],
            body=(body or "")[:1000],
            href=href,
            dedupe_key=dedupe_key,
            read_at=None,
            created_at=int(time.time() * 1000),
        )
        session.add(row)
        return row

    try:
        if db is not None:
            row = _insert(db)
            if row is not None:
                db.flush()
            return row
        with SessionLocal() as session:
            row = _insert(session)
            if row is not None:
                session.commit()
                session.refresh(row)
            return row
    except Exception as exc:
        logger.warning("Failed to create notification for %s: %s", user_id, exc)
        return None


def record_engagement_deltas(
    db: Session,
    *,
    user_id: Optional[str],
    post_id: Optional[str],
    title: Optional[str],
    old_views: Optional[int],
    new_views: int,
    old_likes: Optional[int],
    new_likes: int,
    old_comments: Optional[int],
    new_comments: int,
) -> bool:
    if not user_id or not post_id:
        return False

    has_engagement_baseline = old_likes is not None or old_comments is not None
    delta_likes = max(0, int(new_likes) - int(old_likes)) if old_likes is not None else 0
    delta_comments = max(0, int(new_comments) - int(old_comments)) if old_comments is not None else 0
    delta_views = (
        max(0, int(new_views) - int(old_views))
        if old_views is not None and (has_engagement_baseline or int(old_views) > 0)
        else 0
    )

    if delta_views == 0 and delta_likes == 0 and delta_comments == 0:
        return False

    parts: list[str] = []
    if delta_views > 0:
        parts.append(_plural(delta_views, "view"))
    if delta_likes > 0:
        parts.append(_plural(delta_likes, "like"))
    if delta_comments > 0:
        parts.append(_plural(delta_comments, "comment"))

    short = _short_title(title)
    summary = ", ".join(parts)
    notif_title = f'{summary} on "{short}"'
    notif_body = (
        f"Now at {int(new_views):,} views · {int(new_likes):,} likes · {int(new_comments):,} comments."
    )
    dedupe_key = f"eng:{user_id}:{post_id}:{int(new_views)}:{int(new_likes)}:{int(new_comments)}"

    created = create_notification(
        user_id,
        kind="engagement",
        title=notif_title,
        body=notif_body,
        href="/analytics",
        dedupe_key=dedupe_key,
        db=db,
    )
    return created is not None


def list_notifications(user_id: str, limit: int = 40) -> dict:
    with SessionLocal() as db:
        rows = (
            db.query(Notification)
            .filter(Notification.user_id == user_id)
            .order_by(Notification.created_at.desc())
            .limit(max(1, min(limit, 100)))
            .all()
        )
        unread_count = (
            db.query(Notification.id)
            .filter(Notification.user_id == user_id, Notification.read_at.is_(None))
            .count()
        )
        return {
            "items": [serialize_notification(r) for r in rows],
            "unreadCount": int(unread_count),
        }


def mark_read(user_id: str, notification_id: str) -> int:
    now_ms = int(time.time() * 1000)
    with SessionLocal() as db:
        row = (
            db.query(Notification)
            .filter(Notification.id == notification_id, Notification.user_id == user_id)
            .first()
        )
        if row and row.read_at is None:
            row.read_at = now_ms
            db.commit()
        return int(
            db.query(Notification.id)
            .filter(Notification.user_id == user_id, Notification.read_at.is_(None))
            .count()
        )


def mark_all_read(user_id: str) -> int:
    now_ms = int(time.time() * 1000)
    with SessionLocal() as db:
        db.query(Notification).filter(
            Notification.user_id == user_id,
            Notification.read_at.is_(None),
        ).update({Notification.read_at: now_ms}, synchronize_session=False)
        db.commit()
    return 0


def delete_notification(user_id: str, notification_id: str) -> int:
    with SessionLocal() as db:
        db.query(Notification).filter(
            Notification.id == notification_id,
            Notification.user_id == user_id,
        ).delete(synchronize_session=False)
        db.commit()
        return int(
            db.query(Notification.id)
            .filter(Notification.user_id == user_id, Notification.read_at.is_(None))
            .count()
        )
