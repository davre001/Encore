"""Video upload + fetch routes."""

import errno
import glob
import json
import logging
import mimetypes
import os
import shutil
import threading
import time
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from .. import storage
from ..config import MAX_VIDEO_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_MB
from ..db import SessionLocal
from ..dependencies import get_user_id
from ..models.schemas import AnalysisStatus, Video
from ..models.user import VideoRecord as DBVideoRecord
from ..services import analyze, ffmpeg, gemini, transcribe

router = APIRouter()

_ACTIVE_ANALYSES: set[str] = set()
_ACTIVE_ANALYSES_LOCK = threading.Lock()
_UPLOAD_FINISH_LOCK = threading.Lock()
STALE_DISPATCH_MS = 10_000
STALE_ANALYSIS_MS = 90_000
logger = logging.getLogger(__name__)


def _resolve_src_path(src_path: Optional[str]) -> Optional[str]:
    if not src_path:
        return None
    if os.path.isfile(src_path):
        return src_path
    fallback = os.path.join(storage.UPLOAD_DIR, os.path.basename(src_path))
    if os.path.isfile(fallback):
        return fallback
    return None


def _mirror_video_db(record: dict) -> None:
    try:
        with SessionLocal() as db:
            existing = db.query(DBVideoRecord).filter(DBVideoRecord.id == record["id"]).first()
            if existing:
                existing.user_id = record.get("userId") or existing.user_id
                existing.name = record.get("name") or existing.name
                existing.duration = float(record.get("duration") or existing.duration or 0.0)
                existing.width = record.get("width")
                existing.height = record.get("height")
                existing.src_path = record.get("srcPath") or existing.src_path
            else:
                db.add(
                    DBVideoRecord(
                        id=record["id"],
                        user_id=record.get("userId"),
                        name=record.get("name") or "take.mp4",
                        duration=float(record.get("duration") or 0.0),
                        width=record.get("width"),
                        height=record.get("height"),
                        src_path=record.get("srcPath"),
                        created_at=int(record.get("createdAt") or storage.now_ms()),
                    )
                )
            db.commit()
    except Exception:
        logger.debug("Could not mirror video %s to DB", record.get("id"))


def _get_video_record(video_id: str) -> Optional[dict]:
    record = storage.get_video(video_id)
    if record:
        return record
    try:
        with SessionLocal() as db:
            row = db.query(DBVideoRecord).filter(DBVideoRecord.id == video_id).first()
            if not row:
                return None
            rebuilt = {
                "id": row.id,
                "userId": row.user_id,
                "name": row.name,
                "duration": float(row.duration or 0.0),
                "width": row.width,
                "height": row.height,
                "srcPath": row.src_path,
                "createdAt": int(row.created_at or 0),
            }
            storage.save_video(rebuilt)
            return rebuilt
    except Exception:
        return None


def _status(video_id: str, stage: str, message: str, **extra) -> None:
    storage.save_analysis_status(
        video_id,
        {
            "stage": stage,
            "message": message,
            "done": stage in {"complete", "empty", "error"},
            **extra,
        },
    )


def _too_large_error() -> HTTPException:
    return HTTPException(
        status_code=413,
        detail=f"Video exceeds the {MAX_VIDEO_UPLOAD_MB} MB maximum upload size.",
    )


def _safe_upload_name(filename: str | None) -> str:
    base = os.path.basename(filename or "take.mp4")
    _, ext = os.path.splitext(base)
    return ext or ".mp4"


def _save_video_record(
    *,
    src_path: str,
    filename: str | None,
    user_id: Optional[str],
) -> Video:
    duration = ffmpeg.probe_duration(src_path)
    width, height = ffmpeg.probe_dimensions(src_path)
    video = Video(
        id=storage.new_id("vid"),
        name=filename or "take.mp4",
        duration=duration,
        created_at=storage.now_ms(),
        width=width,
        height=height,
    )
    record = video.model_dump(by_alias=True)
    record["srcPath"] = src_path
    record["userId"] = user_id
    storage.save_video(record)
    _mirror_video_db(record)
    _status(video.id, "uploaded", "Upload complete. Preparing analysis.")
    # Analysis progress belongs on the status the editor polls, not in the chat.
    # A mind line here was written with nobody having asked, and it is the same
    # class of leak as a "Kept …" confirmation after a click.

    _start_analysis(video.id, src_path, duration)
    return video


def _start_analysis(video_id: str, src_path: str, duration: float) -> None:
    """Start analysis independently from the request/response lifecycle."""
    try:
        threading.Thread(
            target=_propose_moments,
            args=(video_id, src_path, duration),
            daemon=True,
            name=f"video-analysis-{video_id}",
        ).start()
    except RuntimeError:
        logger.exception("Could not start analysis worker for video %s", video_id)
        _status(
            video_id,
            "error",
            "The video analysis could not start.",
            errorType="server",
        )


def _propose_moments(video_id: str, src_path: str, duration: float) -> None:
    """Background analysis pipeline. Never raises."""
    with _ACTIVE_ANALYSES_LOCK:
        if video_id in _ACTIVE_ANALYSES:
            return
        _ACTIVE_ANALYSES.add(video_id)
    try:
        _status(video_id, "thinking", "Preparing the video for analysis.")
        _status(video_id, "transcribing", "Reading the audio and speech timing.")
        rows = transcribe.transcribe_words(src_path)
        if rows:
            # Keep the words: the caption job reads this instead of decoding the
            # take a second time, and both features then agree on when a word
            # was said. One read serves both.
            storage.save_transcript(video_id, rows)
        transcript = [
            {"start": row["start"], "end": row["end"], "text": row["text"]}
            for row in rows
        ]
        disconnected_at = None
        highest_progress = 48

        def report_progress(message: str, progress: int) -> None:
            nonlocal highest_progress
            highest_progress = max(highest_progress, progress)
            if disconnected_at is not None:
                elapsed = time.monotonic() - disconnected_at
                if elapsed >= 120:
                    message = "Connection error, check your network."
                elif elapsed >= 60:
                    message = "This is taking longer than usual."
            _status(video_id, "watching", message, progress=highest_progress)

        report_progress("Preparing the video for review.", 48)
        while True:
            moments = analyze.find_moments(
                video_id, duration, transcript, src_path, on_progress=report_progress,
            )
            ai_error = gemini.last_error()
            if moments or not ai_error or ai_error["errorType"] != "network":
                break
            if disconnected_at is None:
                disconnected_at = time.monotonic()
            if time.monotonic() - disconnected_at >= 1800:
                break
            report_progress("Reconnecting to the video AI.", highest_progress)
            time.sleep(5)
        _status(video_id, "generating", "Turning the strongest beats into proposed cuts.")
        storage.save_moments(video_id, moments)
        if moments:
            suffix = "s" if len(moments) != 1 else ""
            _status(video_id, "complete", f"Found {len(moments)} standout moment{suffix}.")
            return

        ai_error = gemini.last_error()
        if ai_error:
            _status(
                video_id,
                "error",
                ai_error["message"],
                errorType=ai_error["errorType"],
            )
        else:
            _status(
                video_id,
                "empty",
                "Finished analysis, but no strong standalone moments were found.",
            )
    except Exception:
        logger.exception("Video analysis failed for video %s", video_id)
        storage.save_moments(video_id, [])
        _status(
            video_id,
            "error",
            "Unexpected error while analyzing the video.",
            errorType="unknown",
        )
    finally:
        with _ACTIVE_ANALYSES_LOCK:
            _ACTIVE_ANALYSES.discard(video_id)


@router.post("", response_model=Video)
async def upload_video(
    file: UploadFile = File(...),
    user_id: Optional[str] = Depends(get_user_id),
) -> Video:
    try:
        src_path = storage.save_upload(file, max_bytes=MAX_VIDEO_UPLOAD_BYTES)
    except ValueError as exc:
        if str(exc) == "VIDEO_TOO_LARGE":
            raise _too_large_error() from exc
        raise
    return _save_video_record(
        src_path=src_path,
        filename=file.filename,
        user_id=user_id,
    )


@router.post("/chunked/start")
def start_chunked_upload(
    filename: Optional[str] = None,
    size: Optional[int] = None,
    chunk_size: Optional[int] = None,
    user_id: Optional[str] = Depends(get_user_id),
) -> dict:
    storage.ensure_dirs()
    ext = _safe_upload_name(filename)
    upload_id = storage.new_id("upload")
    part_path = os.path.join(storage.UPLOAD_DIR, f"{upload_id}{ext}.part")
    if size is not None or chunk_size is not None:
        if size is None or size <= 0 or chunk_size is None or not 0 < chunk_size <= 4 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Invalid upload size.")
        if size > MAX_VIDEO_UPLOAD_BYTES:
            raise _too_large_error()
        if shutil.disk_usage(storage.UPLOAD_DIR).free < 2 * size + 64 * 1024 * 1024:
            raise HTTPException(status_code=507, detail="Not enough space for this video.")
        with open(part_path + ".json", "w", encoding="utf-8") as out:
            json.dump({"size": size, "chunkSize": chunk_size, "userId": user_id}, out)
    with open(part_path, "wb"):
        pass
    return {"uploadId": upload_id, "parallelChunks": size is not None}


def _upload_manifest(part_path: str, user_id: Optional[str]) -> Optional[dict]:
    if not os.path.exists(part_path + ".json"):
        return None
    with open(part_path + ".json", encoding="utf-8") as source:
        manifest = json.load(source)
    if manifest["userId"] != user_id:
        raise HTTPException(status_code=404, detail="Upload session not found.")
    return manifest


def _write_upload_chunk(part_path: str, chunk: bytes, index: Optional[int], user_id: Optional[str]) -> dict:
    manifest = _upload_manifest(part_path, user_id)
    target = part_path
    if manifest:
        if manifest["size"] > MAX_VIDEO_UPLOAD_BYTES:
            raise _too_large_error()
        count = (manifest["size"] + manifest["chunkSize"] - 1) // manifest["chunkSize"]
        if index is None or not 0 <= index < count:
            raise HTTPException(status_code=400, detail="Invalid upload chunk index.")
        expected = min(manifest["chunkSize"], manifest["size"] - index * manifest["chunkSize"])
        if len(chunk) != expected:
            raise HTTPException(status_code=400, detail="Upload chunk size does not match.")
        target = f"{part_path}.chunk-{index}"
    else:
        existing_size = os.path.getsize(part_path) if os.path.exists(part_path) else 0
        if existing_size + len(chunk) > MAX_VIDEO_UPLOAD_BYTES:
            if os.path.exists(part_path):
                os.remove(part_path)
            raise _too_large_error()
    free = shutil.disk_usage(os.path.dirname(part_path)).free
    if free < len(chunk) + 64 * 1024 * 1024:
        raise HTTPException(status_code=507, detail="Not enough space for this video.")
    try:
        if manifest:
            temporary = target + "." + storage.new_id("write")
            try:
                with open(temporary, "wb") as out:
                    out.write(chunk)
                os.replace(temporary, target)
            finally:
                if os.path.exists(temporary):
                    os.remove(temporary)
        else:
            with open(target, "ab") as out:
                out.write(chunk)
    except OSError as exc:
        if exc.errno == errno.ENOSPC:
            raise HTTPException(status_code=507, detail="Not enough space for this video.") from exc
        raise
    return {"ok": True, "size": len(chunk) if manifest else os.path.getsize(part_path)}


@router.post("/chunked/{upload_id}/chunk")
async def append_upload_chunk(
    upload_id: str,
    request: Request,
    index: Optional[int] = None,
    user_id: Optional[str] = Depends(get_user_id),
) -> dict:
    storage.ensure_dirs()
    matches = glob.glob(os.path.join(storage.UPLOAD_DIR, f"{upload_id}.*.part"))
    if not matches:
        raise HTTPException(status_code=404, detail="Upload session not found.")
    part_path = matches[0]
    chunk = await request.body()
    if not chunk:
        raise HTTPException(status_code=400, detail="Upload chunk was empty.")
    return await run_in_threadpool(_write_upload_chunk, part_path, chunk, index, user_id)


@router.post("/chunked/{upload_id}/finish", response_model=Video)
def finish_chunked_upload(
    upload_id: str,
    filename: Optional[str] = None,
    user_id: Optional[str] = Depends(get_user_id),
) -> Video:
    with _UPLOAD_FINISH_LOCK:
        receipt = storage.get_upload_receipt(upload_id)
        if receipt:
            if receipt["userId"] != user_id:
                raise HTTPException(status_code=404, detail="Upload session not found.")
            return Video.model_validate(receipt["video"])
        video = _finish_chunked_upload(upload_id, filename, user_id)
        record = video.model_dump(by_alias=True) if isinstance(video, Video) else video
        storage.save_upload_receipt(upload_id, user_id, record)
        return video


def _finish_chunked_upload(upload_id: str, filename: Optional[str], user_id: Optional[str]) -> Video:
    matches = glob.glob(os.path.join(storage.UPLOAD_DIR, f"{upload_id}.*.part"))
    if not matches:
        raise HTTPException(status_code=404, detail="Upload session not found.")
    part_path = matches[0]
    manifest = _upload_manifest(part_path, user_id)
    if manifest:
        count = (manifest["size"] + manifest["chunkSize"] - 1) // manifest["chunkSize"]
        paths = [f"{part_path}.chunk-{index}" for index in range(count)]
        if manifest["size"] > MAX_VIDEO_UPLOAD_BYTES:
            for path in paths:
                if os.path.exists(path):
                    os.remove(path)
            if os.path.exists(part_path + ".json"):
                os.remove(part_path + ".json")
            if os.path.exists(part_path):
                os.remove(part_path)
            raise _too_large_error()
        for index, path in enumerate(paths):
            expected = min(manifest["chunkSize"], manifest["size"] - index * manifest["chunkSize"])
            if not os.path.exists(path) or os.path.getsize(path) != expected:
                raise HTTPException(status_code=409, detail="The upload is incomplete. Retry the missing chunks.")
        if shutil.disk_usage(storage.UPLOAD_DIR).free < manifest["size"] + 64 * 1024 * 1024:
            raise HTTPException(status_code=507, detail="Not enough space for this video.")
        # Keep chunks until assembly succeeds so a failed finish remains retryable.
        with open(part_path, "wb") as out:
            for path in paths:
                with open(path, "rb") as source:
                    shutil.copyfileobj(source, out)
        for path in paths:
            os.remove(path)
        os.remove(part_path + ".json")
    assembled_size = os.path.getsize(part_path)
    if assembled_size > MAX_VIDEO_UPLOAD_BYTES:
        os.remove(part_path)
        raise _too_large_error()
    if assembled_size <= 0:
        os.remove(part_path)
        raise HTTPException(status_code=400, detail="Upload body was empty.")
    final_path = part_path[:-5]
    os.replace(part_path, final_path)
    return _save_video_record(
        src_path=final_path,
        filename=filename,
        user_id=user_id,
    )

@router.post("/raw", response_model=Video)
async def upload_video_raw(
    request: Request,
    filename: Optional[str] = None,
    user_id: Optional[str] = Depends(get_user_id),
) -> Video:
    storage.ensure_dirs()
    ext = _safe_upload_name(filename or request.headers.get("x-file-name"))
    src_path = os.path.join(storage.UPLOAD_DIR, f"{storage.new_id('src')}{ext}")
    wrote = 0
    try:
        with open(src_path, "wb") as out:
            async for chunk in request.stream():
                if not chunk:
                    continue
                wrote += len(chunk)
                if wrote > MAX_VIDEO_UPLOAD_BYTES:
                    raise _too_large_error()
                out.write(chunk)
    except HTTPException:
        if os.path.exists(src_path):
            os.remove(src_path)
        raise
    except Exception as exc:
        if os.path.exists(src_path):
            os.remove(src_path)
        raise HTTPException(status_code=400, detail="Could not receive upload body.") from exc

    if wrote <= 0:
        if os.path.exists(src_path):
            os.remove(src_path)
        raise HTTPException(status_code=400, detail="Upload body was empty.")

    return _save_video_record(
        src_path=src_path,
        filename=filename or request.headers.get("x-file-name"),
        user_id=user_id,
    )


@router.post("/{video_id}/analysis/retry", response_model=AnalysisStatus)
async def retry_analysis(
    video_id: str,
    user_id: Optional[str] = Depends(get_user_id),
) -> AnalysisStatus:
    record = _get_video_record(video_id)
    if record is None:
        raise HTTPException(status_code=404, detail="video not found")
    if user_id and record.get("userId") and record["userId"] != user_id:
        raise HTTPException(status_code=404, detail="video not found")
    src_path = _resolve_src_path(record.get("srcPath"))
    if not src_path:
        raise HTTPException(
            status_code=404,
            detail="The source video is no longer available. Upload it again.",
        )

    if video_id not in _ACTIVE_ANALYSES:
        storage.save_moments(video_id, [])
        _status(video_id, "queued", "Regenerating moments from the video.")
        _start_analysis(
            video_id,
            src_path,
            float(record.get("duration") or 0),
        )
    status = storage.get_analysis_status(video_id)
    return AnalysisStatus.model_validate(status)


@router.get("/{video_id}/analysis", response_model=AnalysisStatus)
async def get_analysis_status(
    video_id: str,
    user_id: Optional[str] = Depends(get_user_id),
) -> AnalysisStatus:
    record = _get_video_record(video_id)
    if record is None:
        raise HTTPException(status_code=404, detail="video not found")
    if user_id and record.get("userId") and record["userId"] != user_id:
        raise HTTPException(status_code=404, detail="video not found")
    status = storage.get_analysis_status(video_id) or {
        "videoId": video_id,
        "stage": "queued",
        "message": "Waiting to start analysis.",
        "updatedAt": storage.now_ms(),
        "done": False,
    }

    moments = storage.list_moments(video_id)
    if moments and not status.get("done") and video_id not in _ACTIVE_ANALYSES:
        suffix = "s" if len(moments) != 1 else ""
        _status(video_id, "complete", f"Found {len(moments)} standout moment{suffix}.")
        status = storage.get_analysis_status(video_id) or status

    is_running_status = not status.get("done") and status.get("stage") in {
        "queued",
        "uploaded",
        "thinking",
        "transcribing",
        "watching",
        "generating",
    }
    age_ms = storage.now_ms() - int(status.get("updatedAt") or 0)
    stale_after_ms = (
        STALE_DISPATCH_MS
        if status.get("stage") in {"queued", "uploaded"}
        else STALE_ANALYSIS_MS
    )
    src_path = _resolve_src_path(record.get("srcPath"))
    if (
        is_running_status
        and video_id not in _ACTIVE_ANALYSES
        and age_ms > stale_after_ms
        and src_path
    ):
        _status(video_id, "queued", "Resuming analysis after refresh.")
        _start_analysis(
            video_id,
            src_path,
            float(record.get("duration") or 0),
        )
        status = storage.get_analysis_status(video_id) or status

    return AnalysisStatus.model_validate(status)

@router.get("/{video_id}", response_model=Video)
async def get_video(
    video_id: str,
    user_id: Optional[str] = Depends(get_user_id),
) -> Video:
    record = _get_video_record(video_id)
    if record is None:
        raise HTTPException(status_code=404, detail="video not found")
    if user_id and record.get("userId") and record["userId"] != user_id:
        raise HTTPException(status_code=404, detail="video not found")
    return Video.model_validate(record)


@router.get("/{video_id}/file")
async def get_video_file(
    video_id: str,
    user_id: Optional[str] = Depends(get_user_id),
) -> FileResponse:
    """Serve the original uploaded take so the editor can resume playback."""
    record = _get_video_record(video_id)
    if record is None:
        raise HTTPException(status_code=404, detail="video not found")
    if user_id and record.get("userId") and record["userId"] != user_id:
        raise HTTPException(status_code=404, detail="video not found")
    src_path = _resolve_src_path(record.get("srcPath"))
    if not src_path:
        raise HTTPException(status_code=404, detail="video file not found")
    media_type = mimetypes.guess_type(src_path)[0] or "video/mp4"
    return FileResponse(
        src_path,
        media_type=media_type,
        content_disposition_type="inline",
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "private, no-cache",
        },
    )
