"""Projects and history management for Encore — per-user isolated."""

import asyncio
import json
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from ..db import SessionLocal, get_db
from ..dependencies import get_user_id
from ..models.user import Project as DBProject
from ..models.schemas import (
    ProjectCreate,
    ProjectUpdate,
    ProjectResponse,
    MessageResponse,
)
from .. import storage

router = APIRouter()
_PROJECT_READ_TIMEOUT = 3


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

    return ProjectResponse(
        id=db_proj.id,
        name=db_proj.name,
        video_id=db_proj.video_id,
        media_url=db_proj.media_url,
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
        return _cache_project(_db_to_response(found), found.user_id) if found else None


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
            existing.video_id = payload.video_id
            existing.media_url = payload.media_url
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
                media_url=payload.media_url,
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
        storage.update_project(proj_id, storage_dict)
    else:
        storage.save_project(storage_dict)

    return _storage_to_response(storage_dict)


@router.get("", response_model=list[ProjectResponse])
async def list_projects(
    user_id: Optional[str] = Depends(get_user_id),
) -> list[ProjectResponse]:
    """List projects for this user only, ordered by most recently updated."""
    try:
        db_projs = await asyncio.wait_for(asyncio.to_thread(_read_projects, user_id), timeout=_PROJECT_READ_TIMEOUT)
        if db_projs:
            return db_projs
    except (TimeoutError, SQLAlchemyError, OSError):
        stored = [p for p in storage.list_projects() if not user_id or p.get("userId") == user_id]
        if not stored:
            raise HTTPException(status_code=503, detail="Projects are temporarily unavailable. Please try again.")
        return [_storage_to_response(p) for p in stored]

    # Fallback: filter JSON store by userId
    stored = storage.list_projects()
    if user_id:
        stored = [p for p in stored if p.get("userId") == user_id]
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
    if payload.video_id is not None:
        patch["videoId"] = payload.video_id
    if payload.media_url is not None:
        patch["mediaUrl"] = payload.media_url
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
            if payload.video_id is not None:
                db_proj.video_id = payload.video_id
            if payload.media_url is not None:
                db_proj.media_url = payload.media_url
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
            db.commit()
            deleted = True
    except Exception:
        db.rollback()

    store_deleted = storage.delete_project(project_id)
    if not deleted and not store_deleted:
        raise HTTPException(status_code=404, detail="Project not found")

    return MessageResponse(message="Project deleted successfully")
