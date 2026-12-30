"""Tiny JSON-file persistence for Encore.

Each collection is a flat JSON list under DATA_DIR (videos.json, moments.json,
…); uploaded takes live under UPLOAD_DIR. Records are stored in the same
camelCase shape the API returns, so they round-trip straight into the Pydantic
models. A single re-entrant lock guards every read-modify-write — enough for a
single-process demo, and swappable for a real DB later behind these same calls.
"""

import json
import os
import shutil
import threading
import time
import uuid
from typing import Any, Optional

from ..config import DATA_DIR, UPLOAD_DIR

_DEFAULT_DATA_DIR = DATA_DIR
_LOCK = threading.RLock()


def _use_youtube_db() -> bool:
    """Use PostgreSQL/SQLite for YouTube persistence unless DATA_DIR was monkey-patched in tests."""
    return os.path.normpath(DATA_DIR) == os.path.normpath(_DEFAULT_DATA_DIR)


def _yt_row_to_dict(row: Any) -> dict:
    return {
        "id": f"yt_{row.user_id}",
        "userId": row.user_id,
        "refreshToken": row.refresh_token,
        "channelId": row.channel_id,
        "channelTitle": row.channel_title,
        "subscriberCount": int(row.subscriber_count) if row.subscriber_count is not None else None,
        "scope": row.scope,
        "updatedAt": int(row.updated_at or 0),
    }


def _path(name: str) -> str:
    return os.path.join(DATA_DIR, f"{name}.json")


def ensure_dirs() -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(UPLOAD_DIR, exist_ok=True)


def _read(name: str) -> list[dict]:
    path = _path(name)
    if not os.path.exists(path):
        return []
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def _write(name: str, rows: list[dict]) -> None:
    ensure_dirs()
    path = _path(name)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)  # atomic swap on the same filesystem


# --- ids / time ------------------------------------------------------------
def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def now_ms() -> int:
    return int(time.time() * 1000)


# --- generic record ops ----------------------------------------------------
def _insert(name: str, record: dict) -> dict:
    with _LOCK:
        rows = _read(name)
        rows.append(record)
        _write(name, rows)
    return record


def _get(name: str, record_id: str) -> Optional[dict]:
    with _LOCK:
        for row in _read(name):
            if row.get("id") == record_id:
                return row
    return None


def _list_by(name: str, field: str, value: Any) -> list[dict]:
    with _LOCK:
        return [row for row in _read(name) if row.get(field) == value]


def _update(name: str, record_id: str, patch: dict) -> Optional[dict]:
    with _LOCK:
        rows = _read(name)
        updated: Optional[dict] = None
        for i, row in enumerate(rows):
            if row.get("id") == record_id:
                merged = {**row, **patch}
                rows[i] = merged
                updated = merged
                break
        if updated is not None:
            _write(name, rows)
    return updated


# --- uploads ---------------------------------------------------------------
def save_upload(file: Any, max_bytes: Optional[int] = None) -> str:
    """Persist a FastAPI UploadFile-like object; return the saved path.

    Accepts anything with a `.file` stream (UploadFile) or a raw binary stream.
    Raises ValueError("VIDEO_TOO_LARGE") and removes partial files if max_bytes
    is exceeded.
    """
    ensure_dirs()
    filename = getattr(file, "filename", "") or ""
    ext = os.path.splitext(filename)[1] or ".mp4"
    dest = os.path.join(UPLOAD_DIR, f"{new_id('src')}{ext}")
    source = getattr(file, "file", file)
    try:
        source.seek(0)
    except (OSError, AttributeError):
        pass
    total = 0
    try:
        with open(dest, "wb") as out:
            while True:
                buf = source.read(1024 * 1024)
                if not buf:
                    break
                total += len(buf)
                if max_bytes is not None and total > max_bytes:
                    raise ValueError("VIDEO_TOO_LARGE")
                out.write(buf)
    except Exception:
        if os.path.exists(dest):
            os.remove(dest)
        raise
    return dest


# --- videos ----------------------------------------------------------------
def save_video(video: dict) -> dict:
    return _insert("videos", video)


def get_video(video_id: str) -> Optional[dict]:
    return _get("videos", video_id)


def list_videos() -> list[dict]:
    with _LOCK:
        return _read("videos")


# --- moments ---------------------------------------------------------------
def save_moments(video_id: str, moments: list[dict]) -> list[dict]:
    """Replace the moment set for one video (idempotent re-proposal)."""
    with _LOCK:
        rows = [m for m in _read("moments") if m.get("videoId") != video_id]
        rows.extend(moments)
        _write("moments", rows)
    return moments


def get_moment(moment_id: str) -> Optional[dict]:
    return _get("moments", moment_id)


def list_moments(video_id: str) -> list[dict]:
    return _list_by("moments", "videoId", video_id)


def update_moment(moment_id: str, patch: dict) -> Optional[dict]:
    return _update("moments", moment_id, patch)


# --- AI settings -----------------------------------------------------------
def get_ai_settings(user_id: Optional[str]) -> dict:
    key = user_id or "anonymous"
    rows = _list_by("ai_settings", "userId", key)
    if rows:
        return rows[-1]
    return {
        "id": f"ais_{key}",
        "userId": key,
        "aiPermissionMode": "ask",
        "updatedAt": now_ms(),
    }


def save_ai_settings(user_id: Optional[str], patch: dict) -> dict:
    key = user_id or "anonymous"
    current = get_ai_settings(user_id)
    record = {
        **current,
        **patch,
        "id": current.get("id") or f"ais_{key}",
        "userId": key,
        "updatedAt": now_ms(),
    }
    with _LOCK:
        rows = [r for r in _read("ai_settings") if r.get("userId") != key]
        rows.append(record)
        _write("ai_settings", rows)
    return record


# --- YouTube OAuth ---------------------------------------------------------
def save_youtube_state(
    state: str,
    user_id: str,
    expires_at: int,
    return_origin: Optional[str] = None,
) -> dict:
    created_at = now_ms()
    record = {
        "id": state,
        "state": state,
        "userId": user_id,
        "returnOrigin": return_origin,
        "expiresAt": expires_at,
        "createdAt": created_at,
    }
    if _use_youtube_db():
        try:
            from ..db import SessionLocal
            from ..models.user import YouTubeOAuthState

            with SessionLocal() as db:
                db.query(YouTubeOAuthState).filter(
                    YouTubeOAuthState.expires_at < created_at
                ).delete(synchronize_session=False)
                row = db.query(YouTubeOAuthState).filter(YouTubeOAuthState.state == state).first()
                if row is None:
                    row = YouTubeOAuthState(
                        state=state,
                        user_id=user_id,
                        return_origin=return_origin,
                        expires_at=expires_at,
                        created_at=created_at,
                    )
                    db.add(row)
                else:
                    row.user_id = user_id
                    row.return_origin = return_origin
                    row.expires_at = expires_at
                    row.created_at = created_at
                db.commit()
            return record
        except Exception:
            pass
    with _LOCK:
        rows = [r for r in _read("youtube_oauth_states") if r.get("state") != state]
        rows.append(record)
        _write("youtube_oauth_states", rows)
    return record


def pop_youtube_state(state: str) -> Optional[dict]:
    if _use_youtube_db():
        try:
            from ..db import SessionLocal
            from ..models.user import YouTubeOAuthState

            with SessionLocal() as db:
                row = db.query(YouTubeOAuthState).filter(YouTubeOAuthState.state == state).first()
                if row is None:
                    return None
                found = {
                    "id": row.state,
                    "state": row.state,
                    "userId": row.user_id,
                    "returnOrigin": row.return_origin,
                    "expiresAt": int(row.expires_at or 0),
                    "createdAt": int(row.created_at or 0),
                }
                db.delete(row)
                db.commit()
            if int(found.get("expiresAt", 0) or 0) < now_ms():
                return None
            return found
        except Exception:
            pass
    with _LOCK:
        rows = _read("youtube_oauth_states")
        found = next((r for r in rows if r.get("state") == state), None)
        _write(
            "youtube_oauth_states",
            [r for r in rows if r.get("state") != state],
        )
    if not found:
        return None
    if int(found.get("expiresAt", 0) or 0) < now_ms():
        return None
    return found


def get_youtube_connection(user_id: Optional[str]) -> Optional[dict]:
    if not user_id:
        return None
    if _use_youtube_db():
        try:
            from ..db import SessionLocal
            from ..models.user import YouTubeConnection

            with SessionLocal() as db:
                row = (
                    db.query(YouTubeConnection)
                    .filter(YouTubeConnection.user_id == user_id)
                    .first()
                )
                return _yt_row_to_dict(row) if row is not None else None
        except Exception:
            pass
    rows = _list_by("youtube_connections", "userId", user_id)
    return rows[-1] if rows else None


def save_youtube_connection(user_id: str, record: dict) -> dict:
    updated_at = int(record.get("updatedAt") or now_ms())
    saved = {
        "id": f"yt_{user_id}",
        "userId": user_id,
        "updatedAt": updated_at,
        **record,
    }
    if _use_youtube_db():
        try:
            from ..db import SessionLocal
            from ..models.user import YouTubeConnection

            with SessionLocal() as db:
                row = (
                    db.query(YouTubeConnection)
                    .filter(YouTubeConnection.user_id == user_id)
                    .first()
                )
                if row is None:
                    raw_subs = record.get("subscriberCount")
                    row = YouTubeConnection(
                        user_id=user_id,
                        refresh_token=str(record.get("refreshToken") or ""),
                        channel_id=record.get("channelId"),
                        channel_title=record.get("channelTitle"),
                        subscriber_count=int(raw_subs) if raw_subs is not None else None,
                        scope=record.get("scope"),
                        updated_at=updated_at,
                    )
                    db.add(row)
                else:
                    if "refreshToken" in record and record.get("refreshToken"):
                        row.refresh_token = str(record["refreshToken"])
                    if "channelId" in record:
                        row.channel_id = record.get("channelId")
                    if "channelTitle" in record:
                        row.channel_title = record.get("channelTitle")
                    if "subscriberCount" in record:
                        raw_subs = record.get("subscriberCount")
                        row.subscriber_count = int(raw_subs) if raw_subs is not None else None
                    if "scope" in record:
                        row.scope = record.get("scope")
                    row.updated_at = updated_at
                db.commit()
                db.refresh(row)
                saved = _yt_row_to_dict(row)
            # Best-effort mirror to JSON only for DB outage fallback.
            try:
                with _LOCK:
                    rows = [r for r in _read("youtube_connections") if r.get("userId") != user_id]
                    rows.append(saved)
                    _write("youtube_connections", rows)
            except Exception:
                pass
            return saved
        except Exception:
            pass
    with _LOCK:
        rows = [r for r in _read("youtube_connections") if r.get("userId") != user_id]
        rows.append(saved)
        _write("youtube_connections", rows)
    return saved


def list_youtube_connections() -> list[dict]:
    if _use_youtube_db():
        try:
            from ..db import SessionLocal
            from ..models.user import YouTubeConnection

            with SessionLocal() as db:
                rows = db.query(YouTubeConnection).all()
                return [_yt_row_to_dict(r) for r in rows]
        except Exception:
            pass
    with _LOCK:
        return _read("youtube_connections")


def delete_youtube_connection(user_id: str, *, expected_refresh_token: Optional[str] = None) -> None:
    if _use_youtube_db():
        try:
            from ..db import SessionLocal
            from ..models.user import YouTubeConnection

            with SessionLocal() as db:
                query = db.query(YouTubeConnection).filter(YouTubeConnection.user_id == user_id)
                if expected_refresh_token is not None:
                    query = query.filter(YouTubeConnection.refresh_token == expected_refresh_token)
                query.delete(synchronize_session=False)
                db.commit()
        except Exception:
            pass
    with _LOCK:
        rows = [
            r for r in _read("youtube_connections")
            if not (
                r.get("userId") == user_id
                and (expected_refresh_token is None or r.get("refreshToken") == expected_refresh_token)
            )
        ]
        _write("youtube_connections", rows)


def migrate_legacy_youtube_connections() -> int:
    """Copy legacy data/youtube_connections.json rows into the database without overwriting existing rows."""
    if not _use_youtube_db():
        return 0
    with _LOCK:
        legacy_rows = _read("youtube_connections")
    if not legacy_rows:
        return 0
    migrated = 0
    from ..db import SessionLocal
    from ..models.user import YouTubeConnection

    with SessionLocal() as db:
        for item in legacy_rows:
            uid = str(item.get("userId") or "").strip()
            token = str(item.get("refreshToken") or "").strip()
            if not uid or not token:
                continue
            existing = (
                db.query(YouTubeConnection)
                .filter(YouTubeConnection.user_id == uid)
                .first()
            )
            if existing is not None:
                continue
            raw_subs = item.get("subscriberCount")
            db.add(
                YouTubeConnection(
                    user_id=uid,
                    refresh_token=token,
                    channel_id=item.get("channelId"),
                    channel_title=item.get("channelTitle"),
                    subscriber_count=int(raw_subs) if raw_subs is not None else None,
                    scope=item.get("scope"),
                    updated_at=int(item.get("updatedAt") or now_ms()),
                )
            )
            migrated += 1
        if migrated:
            db.commit()
    return migrated


# --- analysis status -------------------------------------------------------
def save_analysis_status(video_id: str, status: dict) -> dict:
    record = {
        "videoId": video_id,
        "updatedAt": now_ms(),
        **status,
    }
    with _LOCK:
        rows = [s for s in _read("analysis_status") if s.get("videoId") != video_id]
        rows.append(record)
        _write("analysis_status", rows)
    return record


def list_analysis_statuses() -> list[dict]:
    with _LOCK:
        return _read("analysis_status")


def get_analysis_status(video_id: str) -> Optional[dict]:
    rows = _list_by("analysis_status", "videoId", video_id)
    return rows[-1] if rows else None


# --- transcripts -----------------------------------------------------------
def save_transcript(video_id: str, rows: list[dict]) -> list[dict]:
    """Cache one video's word-level transcript, replacing any earlier copy.

    Whisper is the slowest thing in the pipeline and it reads the whole take, so
    the moments job — which already transcribes on upload — writes its result
    here for the caption job to reuse. Without this, captioning a 20s cut
    re-decodes the entire video, and the two features can disagree about when a
    word was said.
    """
    record = {"videoId": video_id, "updatedAt": now_ms(), "rows": rows}
    with _LOCK:
        existing = [t for t in _read("transcripts") if t.get("videoId") != video_id]
        existing.append(record)
        _write("transcripts", existing)
    return rows


def get_transcript(video_id: str) -> Optional[list[dict]]:
    """The cached transcript rows for a video, or None when it was never read."""
    rows = _list_by("transcripts", "videoId", video_id)
    if not rows:
        return None
    cached = rows[-1].get("rows")
    return cached if isinstance(cached, list) else None


# --- caption jobs ----------------------------------------------------------
def save_publish_job(clip_id: str, job: dict) -> dict:
    record = {"clipId": clip_id, "updatedAt": now_ms(), **job}
    with _LOCK:
        rows = [row for row in _read("publish_jobs") if row.get("clipId") != clip_id]
        rows.append(record)
        _write("publish_jobs", rows)
    return record


def list_publish_jobs() -> list[dict]:
    with _LOCK:
        return _read("publish_jobs")


def get_publish_job(clip_id: str) -> Optional[dict]:
    rows = _list_by("publish_jobs", "clipId", clip_id)
    return rows[-1] if rows else None


def get_upload_receipt(upload_id: str) -> Optional[dict]:
    return _get("upload_receipts", upload_id)


def save_upload_receipt(upload_id: str, user_id: Optional[str], video: dict) -> dict:
    return _insert("upload_receipts", {"id": upload_id, "userId": user_id, "video": video})


def save_caption_job(clip_id: str, job: dict) -> dict:
    """Progress for one clip's caption generation, one record per clip."""
    record = {
        "clipId": clip_id,
        "updatedAt": now_ms(),
        **job,
    }
    with _LOCK:
        rows = [j for j in _read("caption_jobs") if j.get("clipId") != clip_id]
        rows.append(record)
        _write("caption_jobs", rows)
    return record


def list_caption_jobs() -> list[dict]:
    with _LOCK:
        return _read("caption_jobs")


def get_caption_job(clip_id: str) -> Optional[dict]:
    rows = _list_by("caption_jobs", "clipId", clip_id)
    return rows[-1] if rows else None


def save_project_progress(project_id: str, progress: dict) -> dict:
    """Latest cross-device workflow progress for a project."""
    record = {
        "projectId": project_id,
        "updatedAt": now_ms(),
        **progress,
    }
    with _LOCK:
        rows = [p for p in _read("project_progress") if p.get("projectId") != project_id]
        rows.append(record)
        _write("project_progress", rows)
    return record


def get_project_progress(project_id: str) -> Optional[dict]:
    rows = _list_by("project_progress", "projectId", project_id)
    return rows[-1] if rows else None


# --- clips -----------------------------------------------------------------
def save_clip(clip: dict) -> dict:
    return _insert("clips", clip)


def get_clip(clip_id: str) -> Optional[dict]:
    return _get("clips", clip_id)


def list_clips(video_id: str) -> list[dict]:
    return _list_by("clips", "videoId", video_id)


def list_all_clips() -> list[dict]:
    with _LOCK:
        return _read("clips")


def update_clip(clip_id: str, patch: dict) -> Optional[dict]:
    return _update("clips", clip_id, patch)


# --- posts -----------------------------------------------------------------
def save_post(post: dict) -> dict:
    return _insert("posts", post)


def get_post(post_id: str) -> Optional[dict]:
    return _get("posts", post_id)


def list_posts(video_id: str) -> list[dict]:
    return _list_by("posts", "videoId", video_id)


def list_all_posts() -> list[dict]:
    with _LOCK:
        return _read("posts")


def update_post(post_id: str, patch: dict) -> Optional[dict]:
    return _update("posts", post_id, patch)


# --- messages --------------------------------------------------------------
# Message records carry an extra `threadId` for filtering; the Message schema
# omits it, so it never leaks into the API response.
def save_message(message: dict) -> dict:
    return _insert("messages", message)


def list_messages(thread_id: str) -> list[dict]:
    return _list_by("messages", "threadId", thread_id)


def clear_messages(thread_id: str) -> None:
    with _LOCK:
        rows = _read("messages")
        new_rows = [r for r in rows if r.get("threadId") != thread_id]
        _write("messages", new_rows)


# --- playbook (persistent taste memory) ------------------------------------
def read_playbook() -> list[dict]:
    with _LOCK:
        return _read("playbook")


def write_playbook(rows: list[dict]) -> None:
    with _LOCK:
        _write("playbook", rows)


# --- projects (history & auto-save) ----------------------------------------
def save_project(project: dict) -> dict:
    return _insert("projects", project)


def get_project(project_id: str) -> Optional[dict]:
    return _get("projects", project_id)


def list_projects() -> list[dict]:
    with _LOCK:
        rows = _read("projects")
        # Return sorted by updatedAt descending (most recent first)
        return sorted(rows, key=lambda r: r.get("updatedAt", 0), reverse=True)


def update_project(project_id: str, patch: dict) -> Optional[dict]:
    return _update("projects", project_id, patch)


def delete_project(project_id: str) -> bool:
    with _LOCK:
        rows = _read("projects")
        new_rows = [r for r in rows if r.get("id") != project_id]
        if len(new_rows) != len(rows):
            _write("projects", new_rows)
            return True
        return False
