"""Analytics & Playbook — real metrics and taste memory, scoped per user."""

import asyncio
import json
import os
import statistics
import threading
import time
from datetime import datetime, timezone
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Response

from .. import storage
from ..config import DATA_DIR, VERDICT_MIN_AGE_MS
from ..dependencies import get_user_id
from ..models.schemas import (
    AnalyticsDataResponse,
    AnalyticsPostItem,
    AnalyticsSummary,
    FlopDiagnosisResponse,
    PlaybookRow,
)
from ..models.user import PostAnalytics, PlaybookRule, Project, User
from ..db import SessionLocal
from ..services import (
    analytics as analytics_service,
    gemini,
    notifications as notifications_service,
    playbook,
    youtube,
)

router = APIRouter()


def _format_day(ts_ms: Optional[int], fallback: Optional[str] = None) -> str:
    if ts_ms and ts_ms > 0:
        try:
            dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc)
            return dt.strftime("%b %d").replace(" 0", " ")
        except (ValueError, OSError, OverflowError):
            pass
    if fallback and fallback.lower() != "recent":
        return fallback
    return "—"


_ANALYTICS_CACHE: dict[str, tuple[float, AnalyticsDataResponse]] = {}
_ANALYTICS_CACHE_TTL_S = 30.0
_ANALYTICS_LOCK = threading.Lock()
_ANALYTICS_REFRESHING: set[str] = set()


def _user_review_window(user_id: Optional[str]) -> tuple[int, int]:
    """Return (hours, ms) for this user's selected performance review window (24, 48, or 72h)."""
    if user_id:
        try:
            with SessionLocal() as db:
                from ..models.user import User
                user = db.query(User).filter(User.id == user_id).first()
                if user and user.review_window_hours in (24, 48, 72):
                    hours = int(user.review_window_hours)
                    return hours, hours * 3_600_000
        except Exception:
            pass
    try:
        hours = int(storage.get_ai_settings(user_id).get("reviewWindowHours", 24))
        if hours in (24, 48, 72):
            return hours, hours * 3_600_000
    except Exception:
        pass
    return 24, VERDICT_MIN_AGE_MS


def _compute_analytics(
    user_id: Optional[str],
    review_hours: int,
    review_window_ms: int,
    *,
    fetch_live_yt: bool,
) -> tuple[AnalyticsDataResponse, list[str]]:
    with SessionLocal() as db:
        pa_q = db.query(PostAnalytics)
        if user_id:
            pa_q = pa_q.filter(PostAnalytics.user_id == user_id)
        post_rows = pa_q.order_by(PostAnalytics.created_at.desc()).limit(100).all()

        proj_q = db.query(Project).filter(
            Project.status.in_(["posted", "checked"]),
            Project.post_id.isnot(None),
            Project.post_url.isnot(None),
        )
        if user_id:
            proj_q = proj_q.filter(Project.user_id == user_id)
        project_posts = proj_q.order_by(Project.updated_at.desc()).limit(100).all()

        all_video_ids = [
            *(row.post_id for row in post_rows if row.post_id),
            *(proj.post_id for proj in project_posts if proj.post_id),
        ]
        # Fetch live YouTube stats in a single batched API call when requested;
        # otherwise serve the last-persisted DB rows immediately.
        live_yt = youtube.batch_stats(all_video_ids, user_id=user_id) if fetch_live_yt else {}

        project_by_id = {proj.id: proj for proj in project_posts}
        project_by_post_id = {proj.post_id: proj for proj in project_posts if proj.post_id}
        now_ms = storage.now_ms()

        live_views = [
            int(live_yt[r.post_id]["views"]) if (r.post_id and r.post_id in live_yt) else int(r.views or 0)
            for r in post_rows
        ]
        if not live_views:
            live_views = [
                int(live_yt[p.post_id]["views"]) if (p.post_id and p.post_id in live_yt) else int(p.views or 0)
                for p in project_posts
            ]
        experience_level = "new"
        subscriber_count = 0
        dirty = False
        if user_id:
            db_user = db.query(User).filter(User.id == user_id).first()
            if db_user:
                if db_user.experience_level in ("new", "intermediate", "expert"):
                    experience_level = db_user.experience_level
                subscriber_count = int(db_user.subscriber_count or 0)
                yt_conn = storage.get_youtube_connection(user_id)
                yt_subs = yt_conn.get("subscriberCount") if yt_conn else None
                if yt_subs is not None and int(yt_subs) != subscriber_count:
                    subscriber_count = max(0, int(yt_subs))
                    db_user.subscriber_count = subscriber_count
                    dirty = True

        user_median = int(statistics.median(live_views)) if live_views else 0

        for row in post_rows:
            yt = live_yt.get(row.post_id) if row.post_id else None
            published_at = (yt.get("publishedAt") if yt else None) or row.created_at
            old_views = row.views
            old_likes = row.likes
            old_comments = row.comments
            new_views = int(yt["views"]) if yt else int(row.views or 0)
            new_likes = int(yt.get("likes", 0)) if yt else int(row.likes or 0)
            new_comments = int(yt.get("comments", 0)) if yt else int(row.comments or 0)
            is_too_early = analytics_service.too_early(published_at, now_ms, min_age_ms=review_window_ms)

            if fetch_live_yt and yt and user_id and row.post_id:
                if notifications_service.record_engagement_deltas(
                    db,
                    user_id=user_id,
                    post_id=row.post_id,
                    title=(yt.get("title") if yt else None) or row.title,
                    old_views=old_views,
                    new_views=new_views,
                    old_likes=old_likes,
                    new_likes=new_likes,
                    old_comments=old_comments,
                    new_comments=new_comments,
                ):
                    dirty = True
                if (
                    row.views != new_views
                    or row.likes != new_likes
                    or row.comments != new_comments
                ):
                    row.views = new_views
                    row.likes = new_likes
                    row.comments = new_comments
                    dirty = True

            if is_too_early:
                verdict_for_row: Optional[str] = None
            else:
                clip = storage.get_clip(row.clip_id) if row.clip_id else None
                check = analytics_service.build_post_check(
                    clip or {"id": row.clip_id or row.id},
                    row.post_id or row.id,
                    new_views,
                    median=user_median,
                    experience_level=experience_level,
                    subscriber_count=subscriber_count,
                )
                verdict_for_row = check["verdict"]
                if row.views != new_views or row.verdict != verdict_for_row:
                    row.views = new_views
                    row.verdict = verdict_for_row
                    row.note = check["note"]
                    dirty = True
                if (
                    user_id
                    and row.post_id
                    and verdict_for_row in ("hit", "mid", "flop")
                    and published_at
                    and (now_ms - int(published_at)) <= 7 * 24 * 3_600_000
                ):
                    verdict_label = {"hit": "Hit", "mid": "Mid", "flop": "Flop"}[verdict_for_row]
                    display_title = (yt.get("title") if yt else None) or row.title or "Your Short"
                    if notifications_service.create_notification(
                        user_id,
                        kind="video_review",
                        title=f'{review_hours}h review: "{display_title}" landed as {verdict_label}',
                        body=(
                            f"{new_views:,} views · {new_likes:,} likes · {new_comments:,} comments "
                            f"(median {user_median:,}) after {review_hours}h."
                        ),
                        href="/analytics",
                        dedupe_key=f"review:{user_id}:{row.post_id}",
                        db=db,
                    ):
                        dirty = True

            if yt and yt.get("publishedAt"):
                formatted_day = _format_day(yt["publishedAt"])
                if row.day != formatted_day:
                    row.day = formatted_day
                    dirty = True
            if row.post_id and yt:
                storage.update_post(
                    row.post_id,
                    {
                        "views": new_views,
                        "verdict": verdict_for_row or "pending",
                        "postUrl": row.post_url,
                        "checkedAt": now_ms,
                    },
                )
            project = (
                project_by_id.get(row.project_id) if row.project_id else None
            ) or (project_by_post_id.get(row.post_id) if row.post_id else None)
            if project:
                # Never clobber project.updated_at on analytics refresh; repair
                # previously clobbered timestamps using the real YouTube publish time.
                yt_pub = yt.get("publishedAt") if yt else None
                if yt_pub and (project.updated_at or 0) > int(yt_pub) + 3_600_000:
                    project.updated_at = int(yt_pub)
                    dirty = True
                if is_too_early:
                    if project.status != "posted" or project.verdict is not None or project.views != new_views:
                        project.status = "posted"
                        project.verdict = None
                        project.views = new_views
                        dirty = True
                elif verdict_for_row and (
                    project.status != "checked"
                    or project.views != new_views
                    or project.verdict != verdict_for_row
                ):
                    project.status = "checked"
                    project.views = new_views
                    project.verdict = verdict_for_row
                    if row.post_url:
                        project.post_url = row.post_url
                    project.post_id = row.post_id
                    dirty = True

        # Ensure mature posted projects without a PostAnalytics row also get a
        # real hit/mid/flop conclusion after the review window instead of staying "posted".
        for proj in project_posts:
            yt = live_yt.get(proj.post_id) if proj.post_id else None
            yt_pub = yt.get("publishedAt") if yt else None
            if yt_pub and (proj.updated_at or 0) > int(yt_pub) + 3_600_000:
                proj.updated_at = int(yt_pub)
                dirty = True
            published_at = yt_pub or proj.updated_at or proj.created_at
            new_views = int(yt["views"]) if yt else int(proj.views or 0)
            if analytics_service.too_early(published_at, now_ms, min_age_ms=review_window_ms):
                if proj.status != "posted" or proj.verdict is not None or proj.views != new_views:
                    proj.status = "posted"
                    proj.verdict = None
                    proj.views = new_views
                    dirty = True
            else:
                concluded = analytics_service.grade(
                    new_views,
                    median=user_median,
                    experience_level=experience_level,
                    subscriber_count=subscriber_count,
                )
                if proj.status != "checked" or proj.verdict != concluded or proj.views != new_views:
                    proj.status = "checked"
                    proj.verdict = concluded
                    proj.views = new_views
                    dirty = True

        if dirty:
            try:
                db.commit()
            except Exception:
                db.rollback()

        seen_ids: set[str] = set()
        seen_post_ids: set[str] = set()
        seen_project_ids: set[str] = set()
        posts: list[AnalyticsPostItem] = []

        for p in post_rows:
            seen_ids.add(p.id)
            if p.post_id:
                seen_post_ids.add(p.post_id)
            if p.project_id:
                seen_project_ids.add(p.project_id)
            yt = live_yt.get(p.post_id) if p.post_id else None
            published_at = (yt.get("publishedAt") if yt else None) or p.created_at
            views = int(yt["views"]) if yt else int(p.views or 0)
            is_too_early = analytics_service.too_early(published_at, now_ms, min_age_ms=review_window_ms)
            verdict = (
                "pending"
                if is_too_early
                else (p.verdict if p.verdict in ["hit", "mid", "flop"] else analytics_service.grade(views, median=user_median, experience_level=experience_level, subscriber_count=subscriber_count))
            )
            review_ready_at = (
                int(published_at) + review_window_ms
                if is_too_early and published_at
                else None
            )
            posts.append(
                AnalyticsPostItem(
                    id=p.id,
                    day=_format_day(published_at, p.day),
                    title=(yt.get("title") if yt else None) or p.title,
                    hook=p.hook or "",
                    views=views,
                    verdict=verdict,
                    url=p.post_url,
                    published_at=published_at,
                    review_ready_at=review_ready_at,
                    likes=int(yt["likes"]) if yt else 0,
                    comments=int(yt["comments"]) if yt else 0,
                )
            )

        for proj in project_posts:
            if proj.id in seen_ids or proj.id in seen_project_ids:
                continue
            if proj.post_id and proj.post_id in seen_post_ids:
                continue
            seen_ids.add(proj.id)
            if proj.post_id:
                seen_post_ids.add(proj.post_id)
            yt = live_yt.get(proj.post_id) if proj.post_id else None
            published_at = (yt.get("publishedAt") if yt else None) or proj.updated_at or proj.created_at
            views = int(yt["views"]) if yt else int(proj.views or 0)
            is_too_early = analytics_service.too_early(published_at, now_ms, min_age_ms=review_window_ms)
            verdict = (
                "pending"
                if is_too_early
                else (proj.verdict if proj.verdict in ["hit", "mid", "flop"] else analytics_service.grade(views, median=user_median, experience_level=experience_level, subscriber_count=subscriber_count))
            )
            review_ready_at = (
                int(published_at) + review_window_ms
                if is_too_early and published_at
                else None
            )
            posts.append(
                AnalyticsPostItem(
                    id=proj.id,
                    day=_format_day(published_at),
                    title=(yt.get("title") if yt else None) or proj.name,
                    hook="",
                    views=views,
                    verdict=verdict,
                    url=proj.post_url,
                    published_at=published_at,
                    review_ready_at=review_ready_at,
                    likes=int(yt["likes"]) if yt else 0,
                    comments=int(yt["comments"]) if yt else 0,
                )
            )

        posts.sort(key=lambda item: item.published_at or 0, reverse=True)

        total_count = len(posts)
        total_views = sum(p.views for p in posts)
        view_counts = [p.views for p in posts]
        median_views = int(statistics.median(view_counts)) if view_counts else 0
        concluded_posts = [p for p in posts if p.verdict != "pending"]
        hits = sum(1 for p in concluded_posts if p.verdict == "hit")
        flops = sum(1 for p in concluded_posts if p.verdict == "flop")
        mids = sum(1 for p in concluded_posts if p.verdict == "mid")
        hit_rate = round(hits / len(concluded_posts), 2) if concluded_posts else 0.0

        summary = AnalyticsSummary(
            posts=total_count,
            total_views=total_views,
            median=median_views,
            hit_rate=hit_rate,
            hits=hits,
            flops=flops,
            mids=mids,
            review_window_hours=review_hours,
        )

        pb_q = db.query(PlaybookRule)
        if user_id:
            pb_q = pb_q.filter(PlaybookRule.user_id == user_id)
        db_rules = pb_q.order_by(PlaybookRule.hit_rate.desc()).all()

        playbook_list: list[PlaybookRow] = []
        if db_rules:
            for r in db_rules:
                playbook_list.append(
                    PlaybookRow(
                        id=r.id,
                        style=r.style,
                        sample=int(r.sample),
                        hit_rate=float(r.hit_rate),
                        note=r.note or "",
                        locked=bool(r.locked),
                    )
                )

        response = AnalyticsDataResponse(
            posts=posts,
            summary=summary,
            playbook=playbook_list,
        )
        return response, all_video_ids


def _schedule_live_refresh(
    user_id: Optional[str],
    review_hours: int,
    review_window_ms: int,
    cache_key: str,
) -> bool:
    if not youtube.connected(user_id):
        return False
    with _ANALYTICS_LOCK:
        if cache_key in _ANALYTICS_REFRESHING:
            return True
        _ANALYTICS_REFRESHING.add(cache_key)

    def _worker() -> None:
        try:
            fresh, _ = _compute_analytics(
                user_id,
                review_hours,
                review_window_ms,
                fetch_live_yt=True,
            )
            _ANALYTICS_CACHE[cache_key] = (time.monotonic(), fresh)
        except Exception:
            pass
        finally:
            with _ANALYTICS_LOCK:
                _ANALYTICS_REFRESHING.discard(cache_key)

    threading.Thread(target=_worker, daemon=True).start()
    return True


@router.get("", response_model=AnalyticsDataResponse)
def get_analytics(
    response: Response,
    user_id: Optional[str] = Depends(get_user_id),
) -> AnalyticsDataResponse:
    """Retrieve YouTube analytics immediately from cache/DB and refresh live stats in background.

    Defined as a sync handler so FastAPI runs it in its worker threadpool and
    never blocks the asyncio event loop for /api/projects or other routes.
    """
    review_hours, review_window_ms = _user_review_window(user_id)
    cache_key = f"{user_id or '__anon__'}:{review_hours}"
    cached = _ANALYTICS_CACHE.get(cache_key)
    if cached:
        if (time.monotonic() - cached[0]) < _ANALYTICS_CACHE_TTL_S:
            return cached[1]
        if _schedule_live_refresh(user_id, review_hours, review_window_ms, cache_key):
            response.headers["X-Analytics-Refreshing"] = "1"
        return cached[1]

    db_response, all_video_ids = _compute_analytics(
        user_id,
        review_hours,
        review_window_ms,
        fetch_live_yt=False,
    )
    has_real_videos = any(
        vid and not str(vid).startswith(("yt_", "post_")) for vid in all_video_ids
    )
    if has_real_videos and _schedule_live_refresh(
        user_id, review_hours, review_window_ms, cache_key
    ):
        _ANALYTICS_CACHE[cache_key] = (0.0, db_response)
        response.headers["X-Analytics-Refreshing"] = "1"
    else:
        _ANALYTICS_CACHE[cache_key] = (time.monotonic(), db_response)
    return db_response


@router.get("/playbook", response_model=list[PlaybookRow])
async def list_playbook(
    user_id: Optional[str] = Depends(get_user_id),
) -> list[PlaybookRow]:
    """List this user's playbook rules."""
    with SessionLocal() as db:
        q = db.query(PlaybookRule)
        if user_id:
            q = q.filter(PlaybookRule.user_id == user_id)
        rules = q.order_by(PlaybookRule.hit_rate.desc()).all()
        if rules:
            return [
                PlaybookRow(
                    id=r.id,
                    style=r.style,
                    sample=int(r.sample),
                    hit_rate=float(r.hit_rate),
                    note=r.note or "",
                    locked=bool(r.locked),
                )
                for r in rules
            ]

    return []


@router.post("/playbook", response_model=PlaybookRow)
async def update_playbook_rule(
    body: PlaybookRow,
    user_id: Optional[str] = Depends(get_user_id),
) -> PlaybookRow:
    """Create or update a playbook rule for this user."""
    now_ms = int(time.time() * 1000)
    with SessionLocal() as db:
        q = db.query(PlaybookRule).filter(PlaybookRule.style == body.style)
        if user_id:
            q = q.filter(PlaybookRule.user_id == user_id)
        existing = q.first()

        if existing:
            existing.note = body.note
            existing.locked = body.locked
            existing.updated_at = now_ms
            db.commit()
            db.refresh(existing)
            return PlaybookRow(
                id=existing.id,
                style=existing.style,
                sample=int(existing.sample),
                hit_rate=float(existing.hit_rate),
                note=existing.note,
                locked=existing.locked,
            )

        rule = PlaybookRule(
            id=PlaybookRule.new_id(),
            user_id=user_id,
            style=body.style,
            sample=body.sample,
            hit_rate=body.hit_rate,
            note=body.note,
            locked=body.locked,
            created_at=now_ms,
            updated_at=now_ms,
        )
        db.add(rule)
        db.commit()
        db.refresh(rule)
        return PlaybookRow(
            id=rule.id,
            style=rule.style,
            sample=int(rule.sample),
            hit_rate=float(rule.hit_rate),
            note=rule.note,
            locked=rule.locked,
        )


_DIAGNOSIS_CACHE_PATH = os.path.join(DATA_DIR, "flop_diagnoses.json")


def _load_diagnosis_cache() -> dict:
    try:
        with open(_DIAGNOSIS_CACHE_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_diagnosis_cache(cache: dict) -> None:
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        tmp = f"{_DIAGNOSIS_CACHE_PATH}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(cache, fh, indent=2)
        os.replace(tmp, _DIAGNOSIS_CACHE_PATH)
    except Exception:
        pass


def _resolve_video_path(project: Project) -> Optional[str]:
    """Prefer the rendered posted clip file (`renderPath`); fall back to the
    original uploaded take (`srcPath`).
    """
    if project.video_id:
        clips = storage.list_clips(project.video_id)
        for clip in clips:
            if project.post_id and clip.get("postId") == project.post_id:
                rendered = clip.get("renderPath") or clip.get("filePath") or clip.get("renderedPath")
                if rendered and os.path.isfile(rendered):
                    return rendered
        for clip in clips:
            rendered = clip.get("renderPath") or clip.get("filePath") or clip.get("renderedPath")
            if rendered and os.path.isfile(rendered):
                return rendered
        vid = storage.get_video(project.video_id)
        if vid:
            src = vid.get("srcPath") or vid.get("path")
            if src and os.path.isfile(src):
                return src
    return None


@router.post("/diagnose/{project_id}", response_model=FlopDiagnosisResponse)
async def diagnose_project_flop(
    project_id: str,
    user_id: Optional[str] = Depends(get_user_id),
) -> FlopDiagnosisResponse:
    """Have Gemini actually watch the video and review its YouTube analytics to
    explain in plain English what went wrong and what to try instead. Any
    AI-related improvements (captions, cuts, titles, hashtags) are saved to the
    AI's persistent lessons so subsequent videos improve automatically.
    """
    with SessionLocal() as db:
        q = db.query(Project).filter(Project.id == project_id)
        if user_id:
            q = q.filter(Project.user_id == user_id)
        project = q.first()

        pa_row = None
        if not project:
            pa_single = db.query(PostAnalytics).filter(PostAnalytics.id == project_id)
            if user_id:
                pa_single = pa_single.filter(PostAnalytics.user_id == user_id)
            pa_row = pa_single.first()
            if not pa_row:
                raise HTTPException(status_code=404, detail="Project not found")

        pa_q = db.query(PostAnalytics)
        if user_id:
            pa_q = pa_q.filter(PostAnalytics.user_id == user_id)
        pa_rows = pa_q.order_by(PostAnalytics.created_at.desc()).limit(100).all()

        view_counts = [int(r.views or 0) for r in pa_rows]
        median_views = int(statistics.median(view_counts)) if view_counts else 0

        post_id = project.post_id if project else pa_row.post_id
        video_id = project.video_id if project else pa_row.video_id
        views = int((project.views if project else pa_row.views) or 0)
        likes = 0
        comments = 0
        if post_id:
            live = youtube.batch_stats([post_id], user_id=user_id).get(post_id)
            if live:
                views = int(live["views"])
                likes = int(live["likes"])
                comments = int(live["comments"])

        experience_level = "new"
        subscriber_count = 0
        if user_id:
            db_user = db.query(User).filter(User.id == user_id).first()
            if db_user:
                if db_user.experience_level in ("new", "intermediate", "expert"):
                    experience_level = db_user.experience_level
                subscriber_count = int(db_user.subscriber_count or 0)

        stored_verdict = (project.verdict if project else None) or (pa_row.verdict if pa_row else None)
        if stored_verdict in ("mid", "flop"):
            resolved_verdict = stored_verdict
        else:
            resolved_verdict = analytics_service.grade(
                views,
                median=median_views,
                experience_level=experience_level,
                subscriber_count=subscriber_count,
            )
        target_verdict = "mid" if resolved_verdict == "mid" else "flop"

        if project:
            src_path = _resolve_video_path(project)
        else:
            src_path = None
            if pa_row and pa_row.clip_id:
                clip = storage.get_clip(pa_row.clip_id)
                if clip:
                    rendered = clip.get("renderPath") or clip.get("filePath")
                    if rendered and os.path.isfile(rendered):
                        src_path = rendered
            if not src_path and video_id:
                vid = storage.get_video(video_id)
                if vid:
                    src = vid.get("srcPath") or vid.get("path")
                    if src and os.path.isfile(src):
                        src_path = src
        transcript = storage.get_transcript(video_id) if video_id else None

    cache_key = f"v3:{project_id}:{target_verdict}:{views}"
    cache = _load_diagnosis_cache()
    cached = cache.get(cache_key)
    if (
        isinstance(cached, dict)
        and cached.get("reasons")
        and cached.get("suggestions")
        and (cached.get("watchedVideo") or not src_path)
    ):
        return FlopDiagnosisResponse(
            reasons=list(cached["reasons"]),
            suggestions=list(cached["suggestions"]),
            ai_improvements=list(cached.get("aiImprovements") or []),
            watched_video=bool(cached.get("watchedVideo", False)),
        )

    result = await asyncio.to_thread(
        gemini.diagnose_flop,
        src_path=src_path,
        views=views,
        median=median_views,
        likes=likes,
        comments=comments,
        transcript=transcript,
        verdict=target_verdict,
    )

    if result:
        ai_improvements = list(result.get("ai_improvements") or [])
        if ai_improvements:
            playbook.record_ai_lessons(ai_improvements)
        cache[cache_key] = {
            "reasons": result["reasons"],
            "suggestions": result["suggestions"],
            "aiImprovements": ai_improvements,
            "watchedVideo": result["watched_video"],
            "createdAt": storage.now_ms(),
        }
        _save_diagnosis_cache(cache)
        return FlopDiagnosisResponse(
            reasons=result["reasons"],
            suggestions=result["suggestions"],
            ai_improvements=ai_improvements,
            watched_video=result["watched_video"],
        )

    if target_verdict == "mid":
        fallback_reasons = [
            f"This video reached {views:,} views (your channel median is {median_views:,}), landing in the middle without enough momentum to break out.",
            "The opening hook or mid-clip pacing likely held steady viewers back from rewatching, liking, or sharing.",
        ]
        fallback_suggestions = [
            "Tighten the first 1 to 2 seconds so the clip starts straight on the sharpest line or visual moment.",
            "Cut any small pauses or dead air in the middle of the clip to keep energy rising all the way to the payoff.",
            "Strengthen the on-screen opening caption or visual framing so scrolling viewers stop immediately.",
        ]
    else:
        fallback_reasons = [
            f"This video got {views:,} views after more than 24 hours (your usual median is {median_views:,}).",
            "The opening seconds likely didn't grab attention fast enough to keep people watching.",
        ]
        fallback_suggestions = [
            "Cut any slow pause at the very start so the video opens right on the main moment or line.",
            "Make sure your face is well lit, framed clearly, and the audio sounds crisp right from second one.",
        ]
    return FlopDiagnosisResponse(
        reasons=fallback_reasons,
        suggestions=fallback_suggestions,
        ai_improvements=[],
        watched_video=False,
    )
