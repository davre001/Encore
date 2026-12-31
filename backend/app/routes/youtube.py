"""YouTube channel OAuth connection routes."""

import secrets
import threading
import time
from typing import Optional
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import RedirectResponse

from .. import storage
from ..config import (
    CORS_ORIGINS,
    FRONTEND_ORIGIN,
    YOUTUBE_CLIENT_ID,
    YOUTUBE_CLIENT_SECRET,
    YOUTUBE_REDIRECT_URI,
)
from ..db import SessionLocal
from ..dependencies import get_user_id
from ..models.schemas import YouTubeConnectResponse, YouTubeStatus
from ..models.user import User
from ..services import youtube as youtube_service

router = APIRouter()

_YT_STATUS_TTL_S = 15.0
_YT_REFRESHED_AT: dict[str, float] = {}
_YT_LOCK = threading.Lock()
_YT_REFRESHING: set[str] = set()
_ALLOWED_RETURN_PATHS = {"/settings", "/onboarding", "/profile"}


def _redirect_target(raw_return: str | None, fallback_origin: str, status_query: str) -> str:
    base = (str(raw_return or "").strip().rstrip("/")) or fallback_origin.rstrip("/")
    for allowed_path in _ALLOWED_RETURN_PATHS:
        if base.endswith(allowed_path):
            return f"{base}?youtube={status_query}"
    return f"{base}/settings?youtube={status_query}"

SCOPES = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.readonly",
]


def _oauth_ready() -> bool:
    return bool(YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET and YOUTUBE_REDIRECT_URI)


def _resolve_return_origin(request: Request) -> str:
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    allowed = {o.rstrip("/") for o in CORS_ORIGINS if o}
    if origin and origin in allowed:
        return origin
    return FRONTEND_ORIGIN.rstrip("/")


def _status(user_id: Optional[str]) -> YouTubeStatus:
    connection = storage.get_youtube_connection(user_id)
    connected = bool(connection and connection.get("refreshToken"))
    channel_id = connection.get("channelId") if connection else None
    channel_title = connection.get("channelTitle") if connection else None
    return YouTubeStatus(
        connected=connected,
        oauth_ready=_oauth_ready(),
        channel_id=channel_id,
        channel_title=channel_title,
        channel_url=(
            f"https://www.youtube.com/channel/{channel_id}" if channel_id else None
        ),
        subscriber_count=connection.get("subscriberCount") if connection else None,
        updated_at=connection.get("updatedAt") if connection else None,
    )


def _persist_user_channel_meta(
    user_id: str,
    subscriber_count: Optional[int],
    channel_title: Optional[str],
) -> None:
    """Keep the User row and analytics cache aligned with live YouTube channel stats."""
    subs_changed = False
    try:
        with SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user:
                return
            dirty = False
            if subscriber_count is not None and int(user.subscriber_count or 0) != int(subscriber_count):
                user.subscriber_count = max(0, int(subscriber_count))
                dirty = True
                subs_changed = True
            if channel_title and channel_title.strip() and user.name != channel_title.strip():
                user.name = channel_title.strip()
                dirty = True
            if dirty:
                db.commit()
    except Exception:
        return
    if subs_changed:
        try:
            from . import analytics as analytics_routes
            for key in [k for k in analytics_routes._ANALYTICS_CACHE if k.startswith(f"{user_id}:")]:
                analytics_routes._ANALYTICS_CACHE.pop(key, None)
        except Exception:
            pass


def _sync_channel_stats(user_id: str) -> None:
    connection = storage.get_youtube_connection(user_id)
    if not connection or not connection.get("refreshToken"):
        return
    stats = youtube_service.channel_stats(user_id)
    if not stats:
        return
    next_title = stats.get("channelTitle") or connection.get("channelTitle")
    next_subs = stats.get("subscriberCount")
    storage.save_youtube_connection(
        user_id,
        {
            **connection,
            "channelId": stats.get("channelId") or connection.get("channelId"),
            "channelTitle": next_title,
            "subscriberCount": int(next_subs) if next_subs is not None else connection.get("subscriberCount"),
        },
    )
    _persist_user_channel_meta(
        user_id,
        int(next_subs) if next_subs is not None else None,
        next_title,
    )
    _YT_REFRESHED_AT[user_id] = time.monotonic()


def _schedule_channel_refresh(user_id: str) -> bool:
    with _YT_LOCK:
        if user_id in _YT_REFRESHING:
            return True
        _YT_REFRESHING.add(user_id)

    def _worker() -> None:
        try:
            _sync_channel_stats(user_id)
        except Exception:
            pass
        finally:
            with _YT_LOCK:
                _YT_REFRESHING.discard(user_id)

    threading.Thread(target=_worker, daemon=True).start()
    return True


@router.get("/status", response_model=YouTubeStatus)
def youtube_status(
    response: Response,
    user_id: str = Depends(get_user_id),
) -> YouTubeStatus:
    """Return YouTube status immediately, syncing inline on first load if count is unset/0."""
    response.headers["Cache-Control"] = "no-store"
    connection = storage.get_youtube_connection(user_id)
    if connection and connection.get("refreshToken"):
        never_synced = user_id not in _YT_REFRESHED_AT
        stored_subs = connection.get("subscriberCount")
        if never_synced and (stored_subs is None or int(stored_subs) == 0):
            _sync_channel_stats(user_id)
        elif time.monotonic() - _YT_REFRESHED_AT.get(user_id, 0.0) >= _YT_STATUS_TTL_S:
            if _schedule_channel_refresh(user_id):
                response.headers["X-YouTube-Refreshing"] = "1"
    return _status(user_id)


@router.post("/connect", response_model=YouTubeConnectResponse)
async def connect_youtube(
    request: Request,
    return_to: str = Query(default="/settings"),
    user_id: str = Depends(get_user_id),
) -> YouTubeConnectResponse:
    if not _oauth_ready():
        raise HTTPException(
            status_code=400,
            detail="YouTube OAuth is not configured. Set YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, and YOUTUBE_REDIRECT_URI.",
        )
    safe_path = return_to if return_to in _ALLOWED_RETURN_PATHS else "/settings"
    state = secrets.token_urlsafe(32)
    storage.save_youtube_state(
        state,
        user_id,
        storage.now_ms() + 10 * 60 * 1000,
        return_origin=f"{_resolve_return_origin(request)}{safe_path}",
    )
    params = {
        "client_id": YOUTUBE_CLIENT_ID,
        "redirect_uri": YOUTUBE_REDIRECT_URI,
        "response_type": "code",
        "scope": " ".join(SCOPES),
        "access_type": "offline",
        "include_granted_scopes": "true",
        "prompt": "consent",
        "state": state,
    }
    return YouTubeConnectResponse(
        auth_url=f"https://accounts.google.com/o/oauth2/v2/auth?{urlencode(params)}"
    )


@router.get("/callback", include_in_schema=False)
async def youtube_callback(
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
) -> RedirectResponse:
    fallback_origin = FRONTEND_ORIGIN.rstrip("/")
    if error:
        return RedirectResponse(f"{fallback_origin}/settings?youtube=error")
    if not code or not state:
        return RedirectResponse(f"{fallback_origin}/settings?youtube=missing")

    state_record = storage.pop_youtube_state(state)
    if not state_record:
        return RedirectResponse(f"{fallback_origin}/settings?youtube=expired")
    user_id = str(state_record["userId"])
    return_origin = (str(state_record.get("returnOrigin") or "").strip().rstrip("/")) or fallback_origin

    async with httpx.AsyncClient(timeout=30.0) as client:
        token_res = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": YOUTUBE_CLIENT_ID,
                "client_secret": YOUTUBE_CLIENT_SECRET,
                "redirect_uri": YOUTUBE_REDIRECT_URI,
                "grant_type": "authorization_code",
            },
        )
        if token_res.status_code >= 400:
            return RedirectResponse(_redirect_target(return_origin, fallback_origin, "token"))
        tokens = token_res.json()
        refresh_token = tokens.get("refresh_token")
        if not refresh_token:
            existing = storage.get_youtube_connection(user_id)
            if existing and existing.get("refreshToken"):
                refresh_token = existing["refreshToken"]
            else:
                return RedirectResponse(_redirect_target(return_origin, fallback_origin, "no_refresh"))

        access_token = tokens.get("access_token")
        channel_id = None
        channel_title = None
        subscriber_count = None
        if access_token:
            channel_res = await client.get(
                "https://www.googleapis.com/youtube/v3/channels",
                params={"part": "snippet,statistics", "mine": "true"},
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if channel_res.status_code < 400:
                items = channel_res.json().get("items", [])
                if items:
                    channel = items[0]
                    channel_id = channel.get("id")
                    channel_title = channel.get("snippet", {}).get("title")
                    raw_subs = (channel.get("statistics") or {}).get("subscriberCount")
                    if raw_subs is not None:
                        try:
                            subscriber_count = int(raw_subs)
                        except (TypeError, ValueError):
                            subscriber_count = None

    conn_payload = {
        "refreshToken": refresh_token,
        "channelId": channel_id,
        "channelTitle": channel_title or "Connected channel",
        "scope": tokens.get("scope", " ".join(SCOPES)),
    }
    if subscriber_count is not None:
        conn_payload["subscriberCount"] = subscriber_count
    storage.save_youtube_connection(user_id, conn_payload)
    _YT_REFRESHED_AT[user_id] = time.monotonic()
    _persist_user_channel_meta(user_id, subscriber_count, channel_title)
    return RedirectResponse(_redirect_target(return_origin, fallback_origin, "connected"))


@router.delete("/disconnect", response_model=YouTubeStatus)
async def disconnect_youtube(
    user_id: str = Depends(get_user_id),
) -> YouTubeStatus:
    _YT_REFRESHED_AT.pop(user_id, None)
    storage.delete_youtube_connection(user_id)
    return _status(user_id)
