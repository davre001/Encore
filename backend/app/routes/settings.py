"""Creator-level editor settings."""

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends

from .. import storage
from ..db import SessionLocal
from ..dependencies import get_user_id
from ..models.schemas import AiSettings, AiSettingsUpdate
from ..models.user import MindMemory, PostAnalytics, Project, User
from ..services import playbook

router = APIRouter()


def _safe_review_hours(value: object) -> int:
    try:
        hours = int(value)  # type: ignore[arg-type]
        if hours in (24, 48, 72):
            return hours
    except (TypeError, ValueError):
        pass
    return 24


def _load_db_user_settings(user_id: Optional[str]) -> tuple[Optional[int], Optional[str]]:
    if not user_id:
        return None, None
    try:
        with SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user:
                return None, None
            hours = int(user.review_window_hours) if user.review_window_hours in (24, 48, 72) else None
            mode = user.ai_permission_mode if user.ai_permission_mode in ("auto", "ask") else None
            return hours, mode
    except Exception:
        return None, None


@router.get("/ai", response_model=AiSettings)
async def get_ai_settings(
    user_id: Optional[str] = Depends(get_user_id),
) -> AiSettings:
    record = storage.get_ai_settings(user_id)
    db_hours, db_mode = _load_db_user_settings(user_id)
    review_hours = db_hours if db_hours is not None else _safe_review_hours(record.get("reviewWindowHours", 24))
    permission_mode = db_mode if db_mode is not None else (
        record.get("aiPermissionMode") if record.get("aiPermissionMode") in ("auto", "ask") else "ask"
    )
    return AiSettings(
        user_id=user_id,
        ai_permission_mode=permission_mode,
        review_window_hours=review_hours,
        updated_at=record.get("updatedAt", storage.now_ms()),
    )


@router.patch("/ai", response_model=AiSettings)
async def update_ai_settings(
    body: AiSettingsUpdate,
    user_id: Optional[str] = Depends(get_user_id),
) -> AiSettings:
    existing = storage.get_ai_settings(user_id)
    db_hours, db_mode = _load_db_user_settings(user_id)
    fallback_hours = db_hours if db_hours is not None else existing.get("reviewWindowHours", 24)
    fallback_mode = db_mode if db_mode is not None else (
        existing.get("aiPermissionMode") if existing.get("aiPermissionMode") in ("auto", "ask") else "ask"
    )
    review_hours = _safe_review_hours(
        body.review_window_hours
        if body.review_window_hours is not None
        else fallback_hours
    )
    permission_mode = body.ai_permission_mode if body.ai_permission_mode in ("auto", "ask") else fallback_mode
    patch: dict = {
        "aiPermissionMode": permission_mode,
        "reviewWindowHours": review_hours,
    }
    record = storage.save_ai_settings(user_id, patch)
    if user_id:
        try:
            with SessionLocal() as db:
                user = db.query(User).filter(User.id == user_id).first()
                if user:
                    user.review_window_hours = review_hours
                    user.ai_permission_mode = permission_mode
                    db.commit()
        except Exception:
            pass
    return AiSettings(
        user_id=user_id,
        ai_permission_mode=permission_mode,
        review_window_hours=review_hours,
        updated_at=record.get("updatedAt", storage.now_ms()),
    )


@router.get("/export")
def export_user_data(
    user_id: str = Depends(get_user_id),
) -> dict:
    """Export all of this user's Encore data (profile, projects, analytics,
    editing rules, and AI memories) as JSON.
    """
    ai_settings = storage.get_ai_settings(user_id)
    with SessionLocal() as db:
        user = db.query(User).filter(User.id == user_id).first()
        projects = (
            db.query(Project)
            .filter(Project.user_id == user_id)
            .order_by(Project.updated_at.desc())
            .all()
        )
        analytics_rows = (
            db.query(PostAnalytics)
            .filter(PostAnalytics.user_id == user_id)
            .order_by(PostAnalytics.created_at.desc())
            .all()
        )
        memories = (
            db.query(MindMemory)
            .filter(MindMemory.user_id == user_id)
            .order_by(MindMemory.updated_at.desc())
            .all()
        )

        return {
            "exportedAt": datetime.now(timezone.utc).isoformat(),
            "profile": (
                {
                    "id": user.id,
                    "name": user.name,
                    "email": user.email,
                    "authProvider": user.auth_provider,
                    "createdAt": user.created_at,
                }
                if user
                else {"id": user_id}
            ),
            "settings": {
                "aiPermissionMode": ai_settings.get("aiPermissionMode", "ask"),
            },
            "projects": [
                {
                    "id": p.id,
                    "name": p.name,
                    "status": p.status,
                    "verdict": p.verdict,
                    "views": p.views,
                    "postUrl": p.post_url,
                    "postId": p.post_id,
                    "createdAt": p.created_at,
                    "updatedAt": p.updated_at,
                }
                for p in projects
            ],
            "analytics": [
                {
                    "id": a.id,
                    "postId": a.post_id,
                    "title": a.title,
                    "views": int(a.views or 0),
                    "verdict": a.verdict,
                    "day": a.day,
                    "postUrl": a.post_url,
                    "createdAt": a.created_at,
                }
                for a in analytics_rows
            ],
            "editingRulesAndMemories": [
                {
                    "id": m.id,
                    "category": m.category,
                    "key": m.key,
                    "content": m.content,
                    "updatedAt": m.updated_at,
                }
                for m in memories
            ],
            "aiLessons": playbook.get_ai_lessons(limit=50),
        }
