"""Background performance-review emailer.

Checks uploaded Shorts that have passed each user's selected review window
(24h, 48h, or 72h). Once a post crosses that window:
  - hit:  emails live stats + a congratulatory message
  - mid:  emails live stats + plain-English things that can be improved
  - flop: watches the video + reviews analytics, then emails what went wrong
          and practical solutions (and saves any AI-side lessons)

Deduplication, per-user cooldown throttling, and each user's review window are
persisted in PostgreSQL (with local JSON kept in sync as a secondary mirror), so
restarts or ephemeral containers never spam users with duplicate or early emails.
"""

from __future__ import annotations

import json
import logging
import os
import statistics
import threading
import time
from typing import Optional

from sqlalchemy import or_

from .. import storage
from ..config import DATA_DIR
from ..db import SessionLocal
from ..models.user import PostAnalytics, User
from . import (
    analytics as analytics_service,
    email as email_service,
    gemini,
    notifications as notifications_service,
    playbook,
    youtube,
)

logger = logging.getLogger("encore.review_mailer")

_SENT_PATH = os.path.join(DATA_DIR, "review_emails_sent.json")
_LOCK = threading.RLock()
_STARTED = False
_MIN_REVIEW_WINDOW_HOURS = 24
_MAX_EMAIL_AGE_MS = 7 * 24 * 60 * 60 * 1000  # Don't spam videos older than 7 days
_POLL_INTERVAL_S = 60 * 60  # Check once per hour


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


def _review_window_hours(user_id: Optional[str], db_user: Optional[User] = None) -> int:
    if db_user is not None and db_user.review_window_hours in (24, 48, 72):
        return max(_MIN_REVIEW_WINDOW_HOURS, int(db_user.review_window_hours))
    try:
        hours = int(storage.get_ai_settings(user_id).get("reviewWindowHours", 24))
        if hours in (24, 48, 72):
            return max(_MIN_REVIEW_WINDOW_HOURS, hours)
    except Exception:
        pass
    return _MIN_REVIEW_WINDOW_HOURS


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


def backfill_sent_state_to_db() -> tuple[int, int]:
    """One-way idempotent backfill from legacy local JSON files into Postgres."""
    backfilled_posts = 0
    backfilled_users = 0
    now_ms = int(time.time() * 1000)

    try:
        sent_map = _load_sent()
        with SessionLocal() as db:
            # Backfill User.review_window_hours from local ai_settings.json
            users = db.query(User).filter(User.review_window_hours.is_(None)).all()
            for u in users:
                try:
                    raw = storage.get_ai_settings(u.id).get("reviewWindowHours")
                    hours = int(raw) if raw is not None else None
                except Exception:
                    hours = None
                if hours in (24, 48, 72):
                    u.review_window_hours = hours
                    backfilled_users += 1

            # Backfill PostAnalytics.review_email_sent_at from review_emails_sent.json
            for key, ts in sent_map.items():
                if ":" not in key:
                    continue
                uid, pid = key.split(":", 1)
                if not uid or not pid:
                    continue
                stamp = int(ts) if isinstance(ts, (int, float)) and ts > 0 else now_ms
                res = (
                    db.query(PostAnalytics)
                    .filter(
                        PostAnalytics.user_id == uid,
                        PostAnalytics.post_id == pid,
                        PostAnalytics.review_email_sent_at.is_(None),
                    )
                    .update(
                        {PostAnalytics.review_email_sent_at: stamp},
                        synchronize_session=False,
                    )
                )
                if res:
                    backfilled_posts += int(res)

            if backfilled_users or backfilled_posts:
                db.commit()
    except Exception as exc:
        logger.warning("Backfill of review mailer state to DB failed: %s", exc)

    return backfilled_users, backfilled_posts


def check_and_send_due_reviews(target_user_id: Optional[str] = None) -> int:
    """Check all eligible posts that have passed their user's review window and
    send at most one performance review email per user per window (>= 24h).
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
                if not user or not user.email or user.deactivated_at is not None:
                    continue

                window_hours = _review_window_hours(user_id, user)
                window_ms = max(_MIN_REVIEW_WINDOW_HOURS, window_hours) * 3_600_000
                cooldown_cutoff_ms = now_ms - window_ms

                # Per-user cooldown guard: never send more than one update per window (>= 24h)
                if user.last_review_email_at is not None and int(user.last_review_email_at) > cooldown_cutoff_ms:
                    continue

                with _LOCK:
                    sent_map = _load_sent()

                already_sent_pids = {
                    r.post_id
                    for r in user_rows
                    if r.post_id and r.review_email_sent_at is not None
                }

                seen_pids: set[str] = set()
                candidates: list[PostAnalytics] = []
                for r in user_rows:
                    pid = r.post_id
                    if not pid or pid in seen_pids:
                        continue
                    seen_pids.add(pid)
                    if pid in already_sent_pids or f"{user_id}:{pid}" in sent_map:
                        continue
                    candidates.append(r)

                if not candidates:
                    continue

                live_yt = youtube.batch_stats(
                    [r.post_id for r in candidates if r.post_id],
                    user_id=user_id,
                )
                all_views = [int(r.views or 0) for r in user_rows]
                median_views = int(statistics.median(all_views)) if all_views else 0

                for row in candidates:
                    pid = row.post_id
                    if not pid:
                        continue
                    key = f"{user_id}:{pid}"
                    yt = live_yt.get(pid)
                    published_at = (yt.get("publishedAt") if yt else None) or row.created_at
                    if not published_at:
                        continue
                    age_ms = now_ms - int(published_at)

                    # Hard floor: never email before 24h or before user's chosen window (24h/48h/72h)
                    if age_ms < window_ms or age_ms < _MIN_REVIEW_WINDOW_HOURS * 3_600_000:
                        continue

                    # Older than 7 days: permanently mark skipped in DB + JSON
                    if age_ms > _MAX_EMAIL_AGE_MS:
                        db.query(PostAnalytics).filter(
                            PostAnalytics.user_id == user_id,
                            PostAnalytics.post_id == pid,
                            PostAnalytics.review_email_sent_at.is_(None),
                        ).update(
                            {PostAnalytics.review_email_sent_at: now_ms},
                            synchronize_session=False,
                        )
                        db.commit()
                        with _LOCK:
                            sent_map = _load_sent()
                            sent_map[key] = now_ms
                            _save_sent(sent_map)
                        continue

                    # Atomic DB claim BEFORE sending so restarts/multiple instances cannot duplicate
                    prev_last_email_at = user.last_review_email_at
                    user_claim = (
                        db.query(User)
                        .filter(
                            User.id == user_id,
                            or_(
                                User.last_review_email_at.is_(None),
                                User.last_review_email_at <= cooldown_cutoff_ms,
                            ),
                        )
                        .update(
                            {User.last_review_email_at: now_ms},
                            synchronize_session=False,
                        )
                    )
                    if user_claim == 0:
                        db.rollback()
                        break

                    post_claim = (
                        db.query(PostAnalytics)
                        .filter(
                            PostAnalytics.user_id == user_id,
                            PostAnalytics.post_id == pid,
                            PostAnalytics.review_email_sent_at.is_(None),
                        )
                        .update(
                            {PostAnalytics.review_email_sent_at: now_ms},
                            synchronize_session=False,
                        )
                    )
                    if post_claim == 0:
                        db.query(User).filter(User.id == user_id).update(
                            {User.last_review_email_at: prev_last_email_at},
                            synchronize_session=False,
                        )
                        db.commit()
                        continue

                    db.commit()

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
                        src_path = _resolve_video_path(row.video_id, row.clip_id, pid)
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
                        if not reasons or not suggestions:
                            if verdict == "mid":
                                reasons = reasons or [
                                    f"This video reached {views:,} views (your channel median is {median_views:,}), landing in the middle without enough momentum to break out.",
                                    "The opening hook or mid-clip pacing likely held steady viewers back from rewatching, liking, or sharing.",
                                ]
                                suggestions = suggestions or [
                                    "Tighten the first 1 to 2 seconds so the clip starts straight on the sharpest line or visual moment.",
                                    "Cut any small pauses or dead air in the middle of the clip to keep energy rising to the payoff.",
                                    "Strengthen the on-screen opening caption or visual framing so scrolling viewers stop immediately.",
                                ]
                            else:
                                reasons = reasons or [
                                    f"This video got {views:,} views after {window_hours} hours (your channel median is {median_views:,}).",
                                    "The opening seconds likely didn't grab attention fast enough to keep people watching.",
                                ]
                                suggestions = suggestions or [
                                    "Cut any slow pause at the very start so the video opens right on the main moment or line.",
                                    "Make sure your face is well lit, framed clearly, and the audio sounds crisp right from second one.",
                                ]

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
                        recipient_name=user.name,
                        recipient_picture=user.picture,
                    )
                    if delivered:
                        verdict_label = {"hit": "Hit", "mid": "Mid", "flop": "Flop"}.get(
                            verdict.lower(), verdict.title()
                        )
                        notif_body = (
                            f"{views:,} views · {likes:,} likes · {comments:,} comments "
                            f"(median {median_views:,}) after {window_hours}h."
                        )
                        if suggestions:
                            notif_body += f" Tip: {suggestions[0]}"
                        notifications_service.create_notification(
                            user_id,
                            kind="video_review",
                            title=f'{window_hours}h review: "{title}" landed as {verdict_label}',
                            body=notif_body,
                            href="/analytics",
                            dedupe_key=f"review:{user_id}:{pid}",
                        )
                        with _LOCK:
                            sent_map = _load_sent()
                            sent_map[key] = now_ms
                            _save_sent(sent_map)
                        sent_count += 1
                        # At most one post update email per user per window (>= 24h)
                        break

                    # Revert claim so delivery can be retried on a later cycle
                    db.query(PostAnalytics).filter(
                        PostAnalytics.user_id == user_id,
                        PostAnalytics.post_id == pid,
                    ).update(
                        {PostAnalytics.review_email_sent_at: None},
                        synchronize_session=False,
                    )
                    db.query(User).filter(User.id == user_id).update(
                        {User.last_review_email_at: prev_last_email_at},
                        synchronize_session=False,
                    )
                    db.commit()
    except Exception as exc:
        logger.warning("Performance review mailer cycle failed: %s", exc)

    return sent_count


def start_background_mailer(stop_event: Optional[threading.Event] = None) -> None:
    """Start the daemon thread that periodically sends due performance review emails."""
    global _STARTED
    with _LOCK:
        if _STARTED:
            return
        _STARTED = True

    def _wait(seconds: float) -> bool:
        if stop_event is not None:
            return stop_event.wait(seconds)
        time.sleep(seconds)
        return False

    def _loop() -> None:
        backfill_sent_state_to_db()
        # Wait 45s after boot so startup stays fast
        if _wait(45):
            return
        while True:
            check_and_send_due_reviews()
            if _wait(_POLL_INTERVAL_S):
                return

    thread = threading.Thread(target=_loop, name="encore-review-mailer", daemon=True)
    thread.start()
