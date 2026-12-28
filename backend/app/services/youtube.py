"""YouTube publishing integration.

Uploads use the connected user's OAuth refresh token when present. A legacy
environment refresh token is still accepted for local development, but routes
should require a connected user before calling publish for real posting.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime
from functools import partial
from typing import Optional

import httpx

logger = logging.getLogger("uvicorn.error.encore.youtube")

try:
    from google.auth.transport.requests import Request
    from google.auth.exceptions import RefreshError, TransportError
    from google_auth_httplib2 import AuthorizedHttp
    from google.oauth2.credentials import Credentials
    from googleapiclient.discovery import build
    from googleapiclient.errors import HttpError
    from googleapiclient.http import MediaFileUpload
    from httplib2 import Http, ServerNotFoundError
except ImportError:  # optional dependency in local dev
    Request = None
    Credentials = None
    build = None
    HttpError = Exception
    MediaFileUpload = None
    TransportError = ServerNotFoundError = OSError
    AuthorizedHttp = Http = None

    class RefreshError(Exception):
        pass

from .. import storage
from ..config import (
    ANALYTICS_MEDIAN,
    YOUTUBE_CLIENT_ID,
    YOUTUBE_CLIENT_SECRET,
    YOUTUBE_REFRESH_TOKEN,
)

SCOPES = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.readonly",
]


class YouTubeConnectionExpired(RuntimeError):
    """Google rejected the channel authorization; OAuth consent is required."""


def _handle_refresh_error(exc: RefreshError, refresh_token: str, user_id: Optional[str]) -> None:
    invalid_grant = any(
        (isinstance(arg, dict) and arg.get("error") == "invalid_grant")
        or (isinstance(arg, str) and arg.partition(":")[0].strip() == "invalid_grant")
        for arg in exc.args
    )
    if not invalid_grant or getattr(exc, "retryable", False):
        return
    if user_id:
        logger.warning(
            "Removing YouTube connection for user %s due to invalid_grant: %s",
            user_id,
            exc,
        )
        # A concurrent OAuth callback may already have saved a new token.
        storage.delete_youtube_connection(user_id, expected_refresh_token=refresh_token)
    raise YouTubeConnectionExpired(
        "Your YouTube connection has expired. Reconnect your YouTube channel in Settings before posting."
    ) from exc


def _refresh_token_for_user(user_id: Optional[str]) -> str:
    connection = storage.get_youtube_connection(user_id)
    if connection and connection.get("refreshToken"):
        return str(connection["refreshToken"])
    return YOUTUBE_REFRESH_TOKEN.strip()


def connected(user_id: Optional[str] = None) -> bool:
    return bool(
        YOUTUBE_CLIENT_ID.strip()
        and YOUTUBE_CLIENT_SECRET.strip()
        and _refresh_token_for_user(user_id)
    )


def _service(refresh_token: str, user_id: Optional[str] = None):
    if not (Request and Credentials and build):
        raise RuntimeError("YouTube upload dependencies are not installed.")
    credentials = Credentials(
        token=None,
        refresh_token=refresh_token,
        token_uri="https://oauth2.googleapis.com/token",
        client_id=YOUTUBE_CLIENT_ID,
        client_secret=YOUTUBE_CLIENT_SECRET,
        scopes=SCOPES,
    )
    try:
        credentials.refresh(partial(Request(), timeout=30))
    except RefreshError as exc:
        _handle_refresh_error(exc, refresh_token, user_id)
        raise
    transport = Http(timeout=30)
    # YouTube uses 308 for resumable upload progress, without a Location header.
    # Let googleapiclient handle it instead of following it as an HTTP redirect.
    transport.redirect_codes = transport.redirect_codes - {308}
    return build("youtube", "v3", http=AuthorizedHttp(credentials, http=transport))


def publish(clip: dict, src_path: Optional[str] = None, user_id: Optional[str] = None, on_progress=None) -> dict:
    refresh_token = _refresh_token_for_user(user_id)
    if not (YOUTUBE_CLIENT_ID.strip() and YOUTUBE_CLIENT_SECRET.strip() and refresh_token):
        raise RuntimeError("Connect a YouTube channel in Settings before posting.")
    if not src_path or not os.path.exists(src_path):
        raise FileNotFoundError("The source video file is missing, so this cut cannot be uploaded.")

    if not MediaFileUpload:
        raise RuntimeError("YouTube upload dependencies are not installed.")

    description = clip.get("caption") or ""
    hashtags = " ".join(clip.get("hashtags") or [])
    if hashtags:
        description = f"{description}\n\n{hashtags}".strip()

    body = {
        "snippet": {
            "title": clip.get("title") or "Encore cut",
            "description": description,
            "tags": clip.get("tags") or [],
            "categoryId": "24",
        },
        "status": {
            "privacyStatus": "public",
            "selfDeclaredMadeForKids": False,
        },
    }
    media = MediaFileUpload(src_path, chunksize=2 * 1024 * 1024, resumable=True)
    service = None
    disconnected_at = None
    while service is None:
        try:
            service = _service(refresh_token, user_id)
        except (OSError, TransportError, ServerNotFoundError):
            if disconnected_at is None:
                disconnected_at = time.monotonic()
            elapsed = time.monotonic() - disconnected_at
            if elapsed >= 1800:
                raise RuntimeError("YouTube connection timed out.")
            if on_progress:
                on_progress("reconnecting", "Connection error, check your network." if elapsed >= 120 else (
                    "This is taking longer than usual." if elapsed >= 60 else "Connecting to YouTube."
                ), 35)
            time.sleep(5)
    request = (
        service
        .videos()
        .insert(part="snippet,status", body=body, media_body=media)
    )
    response = None
    disconnected_at = None
    while response is None:
        try:
            status, response = request.next_chunk(num_retries=2)
            disconnected_at = None
            if status and on_progress:
                on_progress("uploading", "Uploading the cut to YouTube.", 35 + int(status.progress() * 60))
        except RefreshError as exc:
            _handle_refresh_error(exc, refresh_token, user_id)
            raise
        except (OSError, TransportError, ServerNotFoundError, HttpError) as exc:
            http_status = getattr(getattr(exc, "resp", None), "status", None)
            if isinstance(exc, HttpError) and http_status not in {408, 500, 502, 503, 504}:
                raise
            if disconnected_at is None:
                disconnected_at = time.monotonic()
            elapsed = time.monotonic() - disconnected_at
            if elapsed >= 1800:
                raise RuntimeError("YouTube connection timed out. Check your channel before retrying.") from exc
            if on_progress:
                message = "Connection error, check your network." if elapsed >= 120 else (
                    "This is taking longer than usual." if elapsed >= 60 else "Reconnecting to YouTube."
                )
                on_progress("reconnecting", message, 35)
            # Reuse this resumable request, not a new videos.insert request.
            time.sleep(5)
    video_id = response["id"]
    return {
        "postId": video_id,
        "postUrl": f"https://youtube.com/shorts/{video_id}",
    }


def stats(clip: dict, post: dict, user_id: Optional[str] = None) -> dict:
    refresh_token = _refresh_token_for_user(user_id)
    video_id = post.get("postId") or post.get("id")
    views = int(post.get("views") or 0)

    if video_id and refresh_token and not str(video_id).startswith("yt_"):
        try:
            response = (
                _service(refresh_token, user_id)
                .videos()
                .list(part="statistics", id=video_id)
                .execute()
            )
            items = response.get("items") or []
            if items:
                views = int((items[0].get("statistics") or {}).get("viewCount") or 0)
        except (HttpError, RuntimeError, ValueError, KeyError):
            views = int(post.get("views") or 0)

    if not views and (not video_id or str(video_id).startswith("yt_")):
        views = max(800, int((clip.get("end", 0) - clip.get("start", 0)) * 320))

    if views >= ANALYTICS_MEDIAN * 1.35:
        verdict = "hit"
        note = "Outperformed your current median. Keep this hook style in rotation."
        recut_hook = None
    elif views < ANALYTICS_MEDIAN * 0.65:
        verdict = "flop"
        note = "Under median. Tighten the opening and re-cut around the clearest payoff."
        recut_hook = "Start on the strongest reaction before the context."
    else:
        verdict = "mid"
        note = "Close to median. Worth a caption or hook variation."
        recut_hook = None

    return {
        "postId": post.get("id") or video_id or f"post_{clip['id']}",
        "clipId": clip["id"],
        "views": views,
        "median": ANALYTICS_MEDIAN,
        "verdict": verdict,
        "note": note,
        "recutHook": recut_hook,
    }


def _parse_iso_ms(value: Optional[str]) -> Optional[int]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return int(dt.timestamp() * 1000)
    except ValueError:
        return None


def batch_stats(video_ids: list[str], user_id: Optional[str] = None) -> dict[str, dict]:
    """Fetch live YouTube statistics & snippet metadata for up to 50 videos per call.

    Returns a mapping of YouTube video_id -> {views, likes, comments, publishedAt, title}.
    Non-YouTube IDs (simulated/legacy) are skipped silently.
    """
    refresh_token = _refresh_token_for_user(user_id)
    real_ids = [
        vid for vid in dict.fromkeys(video_ids)
        if vid and not str(vid).startswith(("yt_", "post_"))
    ]
    if not real_ids or not refresh_token:
        return {}

    try:
        service = _service(refresh_token, user_id)
    except Exception:
        return {}

    results: dict[str, dict] = {}
    for offset in range(0, len(real_ids), 50):
        chunk = real_ids[offset : offset + 50]
        try:
            response = (
                service.videos()
                .list(part="snippet,statistics", id=",".join(chunk))
                .execute()
            )
        except (HttpError, RuntimeError, ValueError, KeyError, OSError):
            continue
        for item in response.get("items") or []:
            vid = item.get("id")
            if not vid:
                continue
            stat = item.get("statistics") or {}
            snippet = item.get("snippet") or {}
            results[vid] = {
                "views": int(stat.get("viewCount") or 0),
                "likes": int(stat.get("likeCount") or 0),
                "comments": int(stat.get("commentCount") or 0),
                "publishedAt": _parse_iso_ms(snippet.get("publishedAt")),
                "title": snippet.get("title") or None,
            }
    return results


_TOKEN_LOCK = threading.Lock()
_ACCESS_TOKENS: dict[str, tuple[str, float]] = {}


def _get_access_token(
    refresh_token: str,
    user_id: Optional[str] = None,
    *,
    force_refresh: bool = False,
) -> Optional[str]:
    """Return a cached Google OAuth access token, refreshing it via HTTP when expired."""
    now = time.monotonic()
    if not force_refresh:
        with _TOKEN_LOCK:
            cached = _ACCESS_TOKENS.get(refresh_token)
            if cached and cached[1] > now:
                return cached[0]

    try:
        with httpx.Client(timeout=10.0) as client:
            res = client.post(
                "https://oauth2.googleapis.com/token",
                data={
                    "client_id": YOUTUBE_CLIENT_ID,
                    "client_secret": YOUTUBE_CLIENT_SECRET,
                    "refresh_token": refresh_token,
                    "grant_type": "refresh_token",
                },
            )
    except Exception:
        return None

    if res.status_code in (400, 401):
        try:
            body = res.json()
        except ValueError:
            body = {}
        if body.get("error") == "invalid_grant":
            with _TOKEN_LOCK:
                _ACCESS_TOKENS.pop(refresh_token, None)
            if user_id:
                logger.warning(
                    "Removing YouTube connection for user %s after OAuth token refresh returned invalid_grant: %s",
                    user_id,
                    body,
                )
                storage.delete_youtube_connection(user_id, expected_refresh_token=refresh_token)
        return None

    if res.status_code != 200:
        return None

    try:
        data = res.json()
    except ValueError:
        return None
    access_token = data.get("access_token")
    if not access_token:
        return None
    expires_in = int(data.get("expires_in") or 3600)
    with _TOKEN_LOCK:
        _ACCESS_TOKENS[refresh_token] = (
            str(access_token),
            time.monotonic() + max(60, expires_in - 120),
        )
    return str(access_token)


def channel_stats(user_id: Optional[str] = None) -> dict:
    """Fetch the connected YouTube channel's title, id, and live subscriber count."""
    refresh_token = _refresh_token_for_user(user_id)
    if not (YOUTUBE_CLIENT_ID.strip() and YOUTUBE_CLIENT_SECRET.strip() and refresh_token):
        return {}

    for force in (False, True):
        token = _get_access_token(refresh_token, user_id=user_id, force_refresh=force)
        if not token:
            return {}
        try:
            with httpx.Client(timeout=10.0) as client:
                response = client.get(
                    "https://www.googleapis.com/youtube/v3/channels",
                    params={"part": "snippet,statistics", "mine": "true"},
                    headers={"Authorization": f"Bearer {token}"},
                )
        except Exception:
            return {}
        if response.status_code == 401 and not force:
            continue
        if response.status_code != 200:
            return {}
        try:
            items = response.json().get("items") or []
        except ValueError:
            return {}
        if not items:
            return {}
        channel = items[0]
        stat = channel.get("statistics") or {}
        snippet = channel.get("snippet") or {}
        return {
            "channelId": channel.get("id"),
            "channelTitle": snippet.get("title") or None,
            "subscriberCount": int(stat.get("subscriberCount") or 0),
        }
    return {}

