"""Background performance-review emailer.

Checks uploaded Shorts that have passed each user's selected review window
(24h, 48h, or 72h). Once a post crosses that window:
  - hit:  emails live stats + a congratulatory message
  - mid:  emails live stats + plain-English things that can be improved
  - flop: watches the video + reviews analytics, then emails what went wrong
          and practical solutions (and saves any AI-side lessons)

Each post is emailed at most once (tracked in DATA_DIR/review_emails_sent.json).
Posts older than 7 days are skipped so restarting the server never spams old uploads.
"""

from __future__ import annotations

import json
import logging
import os
import statistics
import threading
import time
from typing import Optional

from .. import storage
from ..config import DATA_DIR
from ..db import SessionLocal
from ..models.user import PostAnalytics, Project, User
from . import analytics as analytics_service, email as email_service, gemini, playbook, youtube

logger = logging.getLogger("encore.review_mailer")

_SENT_PATH = os.path.join(DATA_DIR, "review_emails_sent.json")
_LOCK = threading.RLock()
_STARTED = False
_MAX_EMAIL_AGE_MS = 7 * 24 * 60 * 60 * 1000  # Don't spam videos older than 7 days
_POLL_INTERVAL_S = 10 * 60  # Check every 10 minutes


def _load_sent() -> dict[str, int]:
    try:
        with open(_SENT_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_sent(sent: dict[str, int]) -> None:
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        tmp = f"{_SENT_PATH}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(sent, fh, indent=2)
        os.replace(tmp, _SENT_PATH)
    except Exception:
        pass


def _review_window_hours(user_id: Optional[str]) -> int:
    try:
        hours = int(storage.get_ai_settings(user_id).get("reviewWindowHours", 24))
        if hours in (24, 48, 72):
            return hours
    except Exception:
        pass
    return 24


def _resolve_video_path(video_id: Optional[str], clip_id: Optional[str], post_id: Optional[str]) -> Optional[str]:
    if clip_id:
        clip = storage.get_clip(clip_id)
        if clip:
            rendered = clip.get("renderPath") or clip.get("filePath")
            if rendered and os.path.isfile(rendered):
                return rendered
    if video_id:
        for clip in storage.list_clips(video_id):
            if post_id and clip.get("postId") == post_id:
                rendered = clip.get("renderPath") or clip.get("filePath")
                if rendered and os.path.isfile(rendered):
                    return rendered
        vid = storage.get_video(video_id)
        if vid:
            src = vid.get("srcPath") or vid.get("path")
            if src and os.path.isfile(src):
                return src
    return None


def check_and_send_due_reviews(target_user_id: Optional[str] = None) -> int:
    """Check all eligible posts that have passed their user's review window and
    send one performance review email per matured post.
    """
    sent_count = 0
    now_ms = int(time.time() * 1000)

    try:
        with SessionLocal() as db:
            q = db.query(PostAnalytics).filter(PostAnalytics.post_id.isnot(None))
            if target_user_id:
                q = q.filter(PostAnalytics.user_id == target_user_id)
            rows = q.order_by(PostAnalytics.created_at.desc()).limit(200).all()

            by_user: dict[str, list[PostAnalytics]] = {}
            for row in rows:
                if not row.user_id or not row.post_id:
                    continue
                by_user.setdefault(row.user_id, []).append(row)

            for user_id, user_rows in by_user.items():
                user = db.query(User).filter(User.id == user_id).first()
                if not user or not user.email:
                    continue

                window_hours = _review_window_hours(user_id)
                window_ms = window_hours * 3_600_000

                with _LOCK:
                    sent_map = _load_sent()

                candidates = [
                    r for r in user_rows
                    if f"{user_id}:{r.post_id}" not in sent_map
                ]
                if not candidates:
                    continue

                live_yt = youtube.batch_stats(
                    [r.post_id for r in candidates if r.post_id],
                    user_id=user_id,
                )
                all_views = [int(r.views or 0) for r in user_rows]
                median_views = int(statistics.median(all_views)) if all_views else 0

                for row in candidates:
                    key = f"{user_id}:{row.post_id}"
                    yt = live_yt.get(row.post_id) if row.post_id else None
                    published_at = (yt.get("publishedAt") if yt else None) or row.created_at
                    if not published_at:
                        continue
                    age_ms = now_ms - int(published_at)
                    # Too early — wait until user's selected window (24h / 48h / 72h)
                    if age_ms < window_ms:
                        continue
                    # Older than 7 days — mark skipped so we don't spam historical posts
                    if age_ms > _MAX_EMAIL_AGE_MS:
                        with _LOCK:
                            sent_map = _load_sent()
                            sent_map[key] = now_ms
                            _save_sent(sent_map)
                        continue

                    views = int(yt["views"]) if yt else int(row.views or 0)
                    likes = int(yt["likes"]) if yt else 0
                    comments = int(yt["comments"]) if yt else 0
                    title = (yt.get("title") if yt else None) or row.title or "Your Short"
                    exp_level = user.experience_level if getattr(user, "experience_level", None) in ("new", "intermediate", "expert") else "new"
                    sub_count = int(getattr(user, "subscriber_count", 0) or 0)
                    verdict = analytics_service.grade(
                        views,
                        median=median_views,
                        experience_level=exp_level,
                        subscriber_count=sub_count,
                    )

                    reasons: list[str] = []
                    suggestions: list[str] = []
                    if verdict in {"flop", "mid"}:
                        src_path = _resolve_video_path(row.video_id, row.clip_id, row.post_id)
                        transcript = storage.get_transcript(row.video_id) if row.video_id else None
                        review = gemini.diagnose_flop(
                            src_path=src_path,
                            views=views,
                            median=median_views,
                            likes=likes,
                            comments=comments,
                            transcript=transcript,
                            verdict=verdict,
                        )
                        if review:
                            reasons = review.get("reasons") or []
                            suggestions = review.get("suggestions") or []
                            ai_improvements = review.get("ai_improvements") or []
                            if ai_improvements:
                                playbook.record_ai_lessons(ai_improvements)

                    delivered = email_service.send_performance_review_email(
                        to_email=user.email,
                        title=title,
                        post_url=row.post_url,
                        views=views,
                        likes=likes,
                        comments=comments,
                        median=median_views,
                        verdict=verdict,
                        window_hours=window_hours,
                        reasons=reasons,
                        suggestions=suggestions,
                    )
                    if delivered:
                        with _LOCK:
                            sent_map = _load_sent()
                            sent_map[key] = now_ms
                            _save_sent(sent_map)
                        sent_count += 1
    except Exception as exc:
        logger.warning("Performance review mailer cycle failed: %s", exc)

    return sent_count


def start_background_mailer() -> None:
    """Start the daemon thread that periodically sends due performance review emails."""
    global _STARTED
    with _LOCK:
        if _STARTED:
            return
        _STARTED = True

    def _loop() -> None:
        # Wait 45s after boot so startup stays fast
        time.sleep(45)
        while True:
            check_and_send_due_reviews()
            time.sleep(_POLL_INTERVAL_S)

    thread = threading.Thread(target=_loop, name="encore-review-mailer", daemon=True)
    thread.start()
