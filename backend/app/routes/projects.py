"""Projects and history management for Encore — per-user isolated."""

import asyncio
import json
import os
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from ..db import SessionLocal, get_db
from ..dependencies import get_user_id
from ..models.user import (
    ChatMessage as DBChatMessage,
    Project as DBProject,
    ProjectProgress as DBProjectProgress,
    VideoRecord as DBVideoRecord,
)
from ..models.schemas import (
    ProjectCreate,
    ProjectUpdate,
    ProjectResponse,
    ProjectProgressUpdate,
    ProjectProgressResponse,
    MessageResponse,
)
from .. import storage

router = APIRouter()
_PROJECT_READ_TIMEOUT = 3


def _clean_media_url(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    parsed = urlparse(url)
    if not parsed.query:
        return url
    filtered = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != "access_token"]
    return urlunparse(parsed._replace(query=urlencode(filtered)))


def _stem_lower(name: Optional[str]) -> str:
    if not name:
        return ""
    return os.path.splitext(os.path.basename(name.strip()))[0].strip().lower()


def _heal_missing_video(db: Session, db_proj: DBProject) -> None:
    if db_proj.video_id:
        return
    target_stem = _stem_lower(db_proj.name)
    if not target_stem:
        return
    candidates: list[dict] = []
    for row in storage._read("videos"):
        if db_proj.user_id and row.get("userId") and row.get("userId") != db_proj.user_id:
            continue
        if _stem_lower(row.get("name")) != target_stem:
            continue
        src = row.get("srcPath")
        if src and (os.path.isfile(src) or os.path.isfile(os.path.join(storage.UPLOAD_DIR, os.path.basename(src)))):
            candidates.append(row)
    if not candidates:
        try:
            q = db.query(DBVideoRecord)
            if db_proj.user_id:
                q = q.filter(DBVideoRecord.user_id == db_proj.user_id)
            for row in q.all():
                if _stem_lower(row.name) != target_stem:
                    continue
                src = row.src_path
                if src and (os.path.isfile(src) or os.path.isfile(os.path.join(storage.UPLOAD_DIR, os.path.basename(src)))):
                    candidates.append({
                        "id": row.id,
                        "createdAt": int(row.created_at or 0),
                    })
        except Exception:
            pass
    if not candidates:
        return
    candidates.sort(key=lambda r: int(r.get("createdAt") or 0), reverse=True)
    healed_id = candidates[0]["id"]
    db_proj.video_id = healed_id
    db_proj.media_url = f"/api/videos/{healed_id}/file"
    try:
        db.commit()
        db.refresh(db_proj)
    except Exception:
        db.rollback()


def _verified_status(status: str | None, post_id: str | None, post_url: str | None) -> str:
    current = status or "draft"
    if current in {"posted", "checked"} and not (post_id and post_url):
        return "draft"
    return current


def _storage_to_response(project: dict) -> ProjectResponse:
    next_project = {**project}
    next_project["status"] = _verified_status(
        next_project.get("status"),
        next_project.get("postId"),
        next_project.get("postUrl"),
    )
    return ProjectResponse.model_validate(next_project)


def _db_to_response(db_proj: DBProject) -> ProjectResponse:
    take_segments = []
    clips = []
    effects = {}
    try:
        if db_proj.take_segments:
            take_segments = json.loads(db_proj.take_segments)
    except Exception:
        take_segments = []

    try:
        if db_proj.clips_data:
            clips = json.loads(db_proj.clips_data)
    except Exception:
        clips = []

    try:
        if db_proj.effects:
            effects = json.loads(db_proj.effects)
    except Exception:
        effects = {}

    media_url = _clean_media_url(db_proj.media_url)
    if db_proj.video_id and not media_url:
        media_url = f"/api/videos/{db_proj.video_id}/file"

    return ProjectResponse(
        id=db_proj.id,
        name=db_proj.name,
        video_id=db_proj.video_id,
        media_url=media_url,
        status=_verified_status(db_proj.status, db_proj.post_id, db_proj.post_url),
        take_in=db_proj.take_in or 0.0,
        take_out=db_proj.take_out or 0.0,
        take_segments=take_segments,
        clips=clips,
        effects=effects,
        verdict=db_proj.verdict,
        views=db_proj.views,
        post_url=db_proj.post_url,
        post_id=db_proj.post_id,
        playhead=db_proj.playhead or 0.0,
        created_at=db_proj.created_at,
        updated_at=db_proj.updated_at,
    )


def _cache_project(project: ProjectResponse, user_id: Optional[str]) -> ProjectResponse:
    """Keep a complete, current snapshot for restoring during a slow DB read."""
    record = {**project.model_dump(by_alias=True), "userId": user_id}
    with storage._LOCK:
        existing = storage.get_project(project.id)
        if existing and user_id and existing.get("userId") and existing["userId"] != user_id:
            raise HTTPException(status_code=404, detail="Project not found")
        if existing and int(existing.get("updatedAt", 0)) > project.updated_at:
            return _storage_to_response(existing)
        if existing:
            storage.update_project(project.id, record)
        else:
            storage.save_project(record)
    return project


def _read_project(project_id: str, user_id: Optional[str]) -> Optional[ProjectResponse]:
    # This session belongs to the background read; a request timeout must not
    # close its connection while it is still querying.
    with SessionLocal() as db:
        if db.get_bind().dialect.name == "postgresql":
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
        query = db.query(DBProject).filter(DBProject.id == project_id)
        if user_id:
            query = query.filter(DBProject.user_id == user_id)
        found = query.first()
        if found:
            _heal_missing_video(db, found)
            return _cache_project(_db_to_response(found), found.user_id)
        return None


def _read_projects(user_id: Optional[str]) -> list[ProjectResponse]:
    with SessionLocal() as db:
        if db.get_bind().dialect.name == "postgresql":
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
        query = db.query(DBProject)
        if user_id:
            query = query.filter(DBProject.user_id == user_id)
        return [_cache_project(_db_to_response(row), row.user_id) for row in query.order_by(DBProject.updated_at.desc()).all()]


@router.post("", response_model=ProjectResponse)
def save_or_create_project(
    payload: ProjectCreate,
    db: Session = Depends(get_db),
    user_id: Optional[str] = Depends(get_user_id),
) -> ProjectResponse:
    """Create or upsert a user project — scoped to the authenticated user."""
    now = storage.now_ms()
    proj_id = payload.id or storage.new_id("proj")

    take_segs_json = json.dumps(
        [s.model_dump(by_alias=True) for s in payload.take_segments]
    )
    clips_json = json.dumps([c.model_dump(by_alias=True) for c in payload.clips])
    effects_json = json.dumps(
        payload.effects.model_dump(by_alias=True) if payload.effects else {}
    )

    try:
        q = db.query(DBProject).filter(DBProject.id == proj_id)
        if user_id:
            q = q.filter(DBProject.user_id == user_id)
        existing = q.first()
        if existing:
            existing.name = payload.name
            if payload.video_id:
                existing.video_id = payload.video_id
            cleaned_media = _clean_media_url(payload.media_url)
            if cleaned_media:
                existing.media_url = cleaned_media
            elif existing.video_id and not existing.media_url:
                existing.media_url = f"/api/videos/{existing.video_id}/file"
            existing.status = payload.status
            existing.verdict = payload.verdict
            existing.views = payload.views
            existing.post_url = payload.post_url
            existing.post_id = payload.post_id
            if payload.playhead is not None:
                existing.playhead = payload.playhead
            existing.take_in = payload.take_in
            existing.take_out = payload.take_out
            existing.take_segments = take_segs_json
            existing.clips_data = clips_json
            existing.effects = effects_json
            existing.updated_at = now
            db.commit()
            db.refresh(existing)
            return _cache_project(_db_to_response(existing), user_id)
        else:
            db_proj = DBProject(
                id=proj_id,
                user_id=user_id,
                name=payload.name,
                video_id=payload.video_id,
                media_url=_clean_media_url(payload.media_url) or (f"/api/videos/{payload.video_id}/file" if payload.video_id else None),
                status=payload.status,
                verdict=payload.verdict,
                views=payload.views,
                post_url=payload.post_url,
                post_id=payload.post_id,
                playhead=payload.playhead if payload.playhead is not None else 0.0,
                take_in=payload.take_in,
                take_out=payload.take_out,
                take_segments=take_segs_json,
                clips_data=clips_json,
                effects=effects_json,
                created_at=now,
                updated_at=now,
            )
            db.add(db_proj)
            db.commit()
            db.refresh(db_proj)
            return _cache_project(_db_to_response(db_proj), user_id)
    except Exception:
        db.rollback()

    # Fallback: JSON storage keyed by user
    storage_dict = {
        "id": proj_id,
        "userId": user_id,
        "name": payload.name,
        "videoId": payload.video_id,
        "mediaUrl": payload.media_url,
        "status": payload.status,
        "verdict": payload.verdict,
        "views": payload.views,
        "postUrl": payload.post_url,
        "postId": payload.post_id,
        "playhead": payload.playhead if payload.playhead is not None else 0.0,
        "takeIn": payload.take_in,
        "takeOut": payload.take_out,
        "takeSegments": [s.model_dump(by_alias=True) for s in payload.take_segments],
        "clips": [c.model_dump(by_alias=True) for c in payload.clips],
        "effects": payload.effects.model_dump(by_alias=True) if payload.effects else {},
        "createdAt": now,
        "updatedAt": now,
    }
    existing_store = storage.get_project(proj_id)
    if existing_store and user_id and existing_store.get("userId") and existing_store["userId"] != user_id:
        raise HTTPException(status_code=404, detail="Project not found")
    if existing_store:
        if not storage_dict["videoId"] and existing_store.get("videoId"):
            storage_dict["videoId"] = existing_store["videoId"]
        storage_dict["mediaUrl"] = _clean_media_url(storage_dict["mediaUrl"]) or _clean_media_url(existing_store.get("mediaUrl"))
        storage.update_project(proj_id, storage_dict)
    else:
        storage_dict["mediaUrl"] = _clean_media_url(storage_dict["mediaUrl"])
        storage.save_project(storage_dict)

    return _storage_to_response(storage_dict)


@router.get("", response_model=list[ProjectResponse])
async def list_projects(
    user_id: Optional[str] = Depends(get_user_id),
) -> list[ProjectResponse]:
    """List projects for this user only, ordered by most recently updated."""
    try:
        db_projs = await asyncio.wait_for(asyncio.to_thread(_read_projects, user_id), timeout=_PROJECT_READ_TIMEOUT)
        return db_projs
    except (TimeoutError, SQLAlchemyError, OSError):
        stored = [p for p in storage.list_projects() if not user_id or p.get("userId") == user_id]
        if not stored:
            raise HTTPException(status_code=503, detail="Projects are temporarily unavailable. Please try again.")
        return [_storage_to_response(p) for p in stored]


@router.get("/{project_id}", response_model=ProjectResponse)
async def get_project(
    project_id: str,
    user_id: Optional[str] = Depends(get_user_id),
) -> ProjectResponse:
    """Get a single project — only if it belongs to this user."""
    unavailable = False
    try:
        found = await asyncio.wait_for(asyncio.to_thread(_read_project, project_id, user_id), timeout=_PROJECT_READ_TIMEOUT)
        if found:
            return found
    except (TimeoutError, SQLAlchemyError, OSError):
        unavailable = True

    stored = storage.get_project(project_id)
    if not stored:
        if unavailable:
            raise HTTPException(status_code=503, detail="The saved project is temporarily unavailable. Please try again.")
        raise HTTPException(status_code=404, detail="Project not found")
    if user_id and stored.get("userId") and stored["userId"] != user_id:
        raise HTTPException(status_code=404, detail="Project not found")
    return _storage_to_response(stored)


@router.patch("/{project_id}", response_model=ProjectResponse)
@router.put("/{project_id}", response_model=ProjectResponse)
def update_project(
    project_id: str,
    payload: ProjectUpdate,
    db: Session = Depends(get_db),
    user_id: Optional[str] = Depends(get_user_id),
) -> ProjectResponse:
    """Update / auto-save — only if the project belongs to this user."""
    now = storage.now_ms()
    patch: dict = {"updatedAt": now}

    if payload.name is not None:
        patch["name"] = payload.name
    if payload.video_id:
        patch["videoId"] = payload.video_id
    cleaned_media = _clean_media_url(payload.media_url)
    if cleaned_media:
        patch["mediaUrl"] = cleaned_media
    if payload.status is not None:
        patch["status"] = payload.status
    if payload.verdict is not None:
        patch["verdict"] = payload.verdict
    if payload.views is not None:
        patch["views"] = payload.views
    if payload.post_url is not None:
        patch["postUrl"] = payload.post_url
    if payload.post_id is not None:
        patch["postId"] = payload.post_id
    if payload.playhead is not None:
        patch["playhead"] = payload.playhead
    if payload.take_in is not None:
        patch["takeIn"] = payload.take_in
    if payload.take_out is not None:
        patch["takeOut"] = payload.take_out
    if payload.take_segments is not None:
        patch["takeSegments"] = [
            s.model_dump(by_alias=True) for s in payload.take_segments
        ]
    if payload.clips is not None:
        patch["clips"] = [c.model_dump(by_alias=True) for c in payload.clips]
    if payload.effects is not None:
        patch["effects"] = payload.effects.model_dump(by_alias=True)

    try:
        q = db.query(DBProject).filter(DBProject.id == project_id)
        if user_id:
            q = q.filter(DBProject.user_id == user_id)
        db_proj = q.first()
        if db_proj:
            if payload.name is not None:
                db_proj.name = payload.name
            if payload.video_id:
                db_proj.video_id = payload.video_id
            if cleaned_media:
                db_proj.media_url = cleaned_media
            elif db_proj.video_id and not db_proj.media_url:
                db_proj.media_url = f"/api/videos/{db_proj.video_id}/file"
            if payload.status is not None:
                db_proj.status = payload.status
            if payload.verdict is not None:
                db_proj.verdict = payload.verdict
            if payload.views is not None:
                db_proj.views = payload.views
            if payload.post_url is not None:
                db_proj.post_url = payload.post_url
            if payload.post_id is not None:
                db_proj.post_id = payload.post_id
            if payload.playhead is not None:
                db_proj.playhead = payload.playhead
            if payload.take_in is not None:
                db_proj.take_in = payload.take_in
            if payload.take_out is not None:
                db_proj.take_out = payload.take_out
            if payload.take_segments is not None:
                db_proj.take_segments = json.dumps(patch["takeSegments"])
            if payload.clips is not None:
                db_proj.clips_data = json.dumps(patch["clips"])
            if payload.effects is not None:
                db_proj.effects = json.dumps(patch["effects"])
            db_proj.updated_at = now
            db.commit()
            db.refresh(db_proj)
            return _cache_project(_db_to_response(db_proj), user_id)
    except Exception:
        db.rollback()

    updated = storage.update_project(project_id, patch)
    if not updated:
        full_dict = {
            "id": project_id,
            "userId": user_id,
            "name": payload.name or "Untitled",
            "videoId": payload.video_id,
            "mediaUrl": payload.media_url,
            "status": payload.status or "draft",
            "verdict": patch.get("verdict"),
            "views": patch.get("views"),
            "postUrl": patch.get("postUrl"),
            "postId": patch.get("postId"),
            "playhead": patch.get("playhead", 0.0),
            "takeIn": payload.take_in or 0.0,
            "takeOut": payload.take_out or 0.0,
            "takeSegments": patch.get("takeSegments", []),
            "clips": patch.get("clips", []),
            "effects": patch.get("effects", {}),
            "createdAt": now,
            "updatedAt": now,
        }
        storage.save_project(full_dict)
        return _storage_to_response(full_dict)

    return _storage_to_response(updated)


@router.delete("/{project_id}", response_model=MessageResponse)
def delete_project(
    project_id: str,
    db: Session = Depends(get_db),
    user_id: Optional[str] = Depends(get_user_id),
) -> MessageResponse:
    """Delete a project — only if it belongs to this user."""
    deleted = False
    try:
        q = db.query(DBProject).filter(DBProject.id == project_id)
        if user_id:
            q = q.filter(DBProject.user_id == user_id)
        db_proj = q.first()
        if db_proj:
            db.delete(db_proj)
            db.query(DBProjectProgress).filter(DBProjectProgress.project_id == project_id).delete()
            db.query(DBChatMessage).filter(DBChatMessage.thread_id == project_id).delete()
            db.commit()
            deleted = True
    except Exception:
        db.rollback()

    store_deleted = storage.delete_project(project_id)
    with storage._LOCK:
        rows = [p for p in storage._read("project_progress") if p.get("projectId") != project_id]
        storage._write("project_progress", rows)
    if not deleted and not store_deleted:
        raise HTTPException(status_code=404, detail="Project not found")

    return MessageResponse(message="Project deleted successfully")


_SERVER_JOB_FRESH_MS = 15 * 60 * 1000
_CLIENT_ACTION_FRESH_MS = 120 * 1000


def _db_progress_to_dict(row: DBProjectProgress) -> dict:
    return {
        "projectId": row.project_id,
        "userId": row.user_id,
        "active": bool(row.active),
        "paused": bool(row.paused),
        "status": row.status or "idle",
        "kind": row.kind,
        "message": row.message or "",
        "percent": row.percent,
        "error": row.error,
        "clipId": row.clip_id,
        "updatedAt": int(row.updated_at or 0),
    }


def _read_project_progress_db(project_id: str, user_id: Optional[str]) -> Optional[dict]:
    with SessionLocal() as db:
        if db.get_bind().dialect.name == "postgresql":
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
        query = db.query(DBProjectProgress).filter(DBProjectProgress.project_id == project_id)
        if user_id:
            query = query.filter(DBProjectProgress.user_id == user_id)
        found = query.first()
        return _db_progress_to_dict(found) if found else None


def _resolve_live_project_progress(
    project: ProjectResponse,
    stored_progress: Optional[dict],
) -> ProjectProgressResponse:
    now = storage.now_ms()

    # An explicit pause on any device wins across all devices.
    if stored_progress and stored_progress.get("paused"):
        return ProjectProgressResponse(
            project_id=project.id,
            active=False,
            paused=True,
            status="paused",
            kind=stored_progress.get("kind"),
            message=stored_progress.get("message") or "Paused",
            percent=stored_progress.get("percent"),
            error=stored_progress.get("error"),
            clip_id=stored_progress.get("clipId"),
            updated_at=int(stored_progress.get("updatedAt") or now),
        )

    clip_ids: list[str] = []
    seen_clip_ids: set[str] = set()
    for c in project.clips or []:
        cid = getattr(c, "id", None)
        if cid and cid not in seen_clip_ids:
            seen_clip_ids.add(cid)
            clip_ids.append(cid)
    if project.video_id:
        for row in storage.list_clips(project.video_id):
            cid = row.get("id")
            if cid and cid not in seen_clip_ids:
                seen_clip_ids.add(cid)
                clip_ids.append(cid)

    # 1. Active publish job
    for cid in clip_ids:
        job = storage.get_publish_job(cid)
        if job and not job.get("done"):
            updated = int(job.get("updatedAt") or 0)
            if now - updated <= _SERVER_JOB_FRESH_MS:
                return ProjectProgressResponse(
                    project_id=project.id,
                    active=True,
                    paused=False,
                    status="running",
                    kind="publish",
                    message=job.get("message") or "Publishing to YouTube...",
                    percent=job.get("progress"),
                    error=None,
                    clip_id=cid,
                    updated_at=updated or now,
                )

    # 2. Active caption job
    for cid in clip_ids:
        job = storage.get_caption_job(cid)
        if job and not job.get("done"):
            updated = int(job.get("updatedAt") or 0)
            if now - updated <= _SERVER_JOB_FRESH_MS:
                return ProjectProgressResponse(
                    project_id=project.id,
                    active=True,
                    paused=False,
                    status="running",
                    kind="caption",
                    message=job.get("message") or "Generating captions...",
                    percent=job.get("progress"),
                    error=None,
                    clip_id=cid,
                    updated_at=updated or now,
                )

    # 3. Active video analysis job
    if project.video_id:
        status = storage.get_analysis_status(project.video_id)
        if status and not status.get("done"):
            updated = int(status.get("updatedAt") or 0)
            if now - updated <= _SERVER_JOB_FRESH_MS:
                return ProjectProgressResponse(
                    project_id=project.id,
                    active=True,
                    paused=False,
                    status="running",
                    kind="analysis",
                    message=status.get("message") or "Analyzing video...",
                    percent=status.get("progress"),
                    error=None,
                    clip_id=None,
                    updated_at=updated or now,
                )

    # 4. Stored cross-device progress record
    if stored_progress:
        updated = int(stored_progress.get("updatedAt") or 0)
        is_active = bool(stored_progress.get("active"))
        if is_active and now - updated > _CLIENT_ACTION_FRESH_MS:
            return ProjectProgressResponse(
                project_id=project.id,
                active=False,
                paused=False,
                status="idle",
                kind=None,
                message="",
                percent=None,
                error=None,
                clip_id=None,
                updated_at=updated or now,
            )
        raw_status = stored_progress.get("status") or ("running" if is_active else "idle")
        if raw_status not in {"idle", "running", "paused", "success", "error"}:
            raw_status = "running" if is_active else "idle"
        return ProjectProgressResponse(
            project_id=project.id,
            active=is_active,
            paused=False,
            status=raw_status,
            kind=stored_progress.get("kind"),
            message=stored_progress.get("message") or "",
            percent=stored_progress.get("percent"),
            error=stored_progress.get("error"),
            clip_id=stored_progress.get("clipId"),
            updated_at=updated or now,
        )

    return ProjectProgressResponse(
        project_id=project.id,
        active=False,
        paused=False,
        status="idle",
        kind=None,
        message="",
        percent=None,
        error=None,
        clip_id=None,
        updated_at=now,
    )


@router.get("/{project_id}/progress", response_model=ProjectProgressResponse)
async def get_project_progress_endpoint(
    project_id: str,
    user_id: Optional[str] = Depends(get_user_id),
) -> ProjectProgressResponse:
    """Return live + persisted workflow progress for a project across devices."""
    project = await get_project(project_id, user_id)
    db_record: Optional[dict] = None
    try:
        db_record = await asyncio.wait_for(
            asyncio.to_thread(_read_project_progress_db, project_id, user_id),
            timeout=_PROJECT_READ_TIMEOUT,
        )
    except (TimeoutError, SQLAlchemyError, OSError):
        db_record = None

    cache_record = storage.get_project_progress(project_id)
    if cache_record and user_id and cache_record.get("userId") and cache_record["userId"] != user_id:
        cache_record = None

    record: Optional[dict] = None
    if db_record and cache_record:
        record = cache_record if int(cache_record.get("updatedAt") or 0) > int(db_record.get("updatedAt") or 0) else db_record
    else:
        record = db_record or cache_record

    return _resolve_live_project_progress(project, record)


@router.put("/{project_id}/progress", response_model=ProjectProgressResponse)
async def put_project_progress_endpoint(
    project_id: str,
    payload: ProjectProgressUpdate,
    db: Session = Depends(get_db),
    user_id: Optional[str] = Depends(get_user_id),
) -> ProjectProgressResponse:
    """Persist workflow progress for a project so all devices stay in sync."""
    await get_project(project_id, user_id)
    now = storage.now_ms()
    status_val = "paused" if payload.paused else ("running" if payload.active and payload.status == "idle" else payload.status)

    cache_payload = {
        "userId": user_id,
        "active": payload.active and not payload.paused,
        "paused": payload.paused,
        "status": status_val,
        "kind": payload.kind,
        "message": payload.message or "",
        "percent": payload.percent,
        "error": payload.error,
        "clipId": payload.clip_id,
        "updatedAt": now,
    }
    storage.save_project_progress(project_id, cache_payload)

    try:
        existing = db.query(DBProjectProgress).filter(DBProjectProgress.project_id == project_id).first()
        if existing:
            if user_id and existing.user_id and existing.user_id != user_id:
                raise HTTPException(status_code=404, detail="Project not found")
            existing.user_id = user_id or existing.user_id
            existing.active = cache_payload["active"]
            existing.paused = cache_payload["paused"]
            existing.status = cache_payload["status"]
            existing.kind = cache_payload["kind"]
            existing.message = cache_payload["message"]
            existing.percent = cache_payload["percent"]
            existing.error = cache_payload["error"]
            existing.clip_id = cache_payload["clipId"]
            existing.updated_at = now
        else:
            db.add(
                DBProjectProgress(
                    project_id=project_id,
                    user_id=user_id,
                    active=cache_payload["active"],
                    paused=cache_payload["paused"],
                    status=cache_payload["status"],
                    kind=cache_payload["kind"],
                    message=cache_payload["message"],
                    percent=cache_payload["percent"],
                    error=cache_payload["error"],
                    clip_id=cache_payload["clipId"],
                    updated_at=now,
                )
            )
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()

    return ProjectProgressResponse(
        project_id=project_id,
        active=cache_payload["active"],
        paused=cache_payload["paused"],
        status=cache_payload["status"],
        kind=cache_payload["kind"],
        message=cache_payload["message"],
        percent=cache_payload["percent"],
        error=cache_payload["error"],
        clip_id=cache_payload["clipId"],
        updated_at=now,
    )
