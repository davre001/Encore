"""Post copy: title, description, hashtags, and search tags for a cut.

Feeds real clip transcript context, creator profile/niche, connected channel
identity, persistent voice/tenet notes, and recent clip hashtag sets so the
publishing layer acts like a social media manager rather than a generic caption
writer.
"""

import re
from typing import Optional

from .. import storage
from . import gemini, minds

_DEFAULT_HASHTAGS = ["#shorts"]
_DEFAULT_TAGS = ["shorts"]


def _transcript_hint(moment: dict, transcript: Optional[list[dict]]) -> str:
    """A short quote of what is actually said inside the moment."""
    if not transcript:
        return ""
    start, end = float(moment.get("start") or 0), float(moment.get("end") or 0)
    said = " ".join(
        str(seg.get("text", ""))
        for seg in transcript
        if float(seg.get("end", 0)) >= start and float(seg.get("start", 0)) <= end
    ).strip()
    return f'What is said in this clip: "{said[:800]}".\n' if said else ""


def _niche_tag(niche: str) -> Optional[str]:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "", (niche or "").strip()).lower()
    if not cleaned:
        return None
    return cleaned[:24]


def _load_user_niche(user_id: Optional[str]) -> str:
    if not user_id:
        return ""
    try:
        from ..db import SessionLocal
        from ..models.user import User

        with SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            return (user.niche or "").strip() if user else ""
    except Exception:
        return ""


def _creator_profile_hint(
    user_id: Optional[str],
    video_id: Optional[str] = None,
) -> str:
    """Return niche, bio, channel identity, voice notes, and recent clip sets."""
    lines: list[str] = []

    if user_id:
        try:
            from ..db import SessionLocal
            from ..models.user import PostAnalytics, User

            with SessionLocal() as db:
                user = db.query(User).filter(User.id == user_id).first()
                if user:
                    if user.niche and user.niche.strip():
                        lines.append(f"Creator niche: {user.niche.strip()}")
                    if user.bio and user.bio.strip():
                        lines.append(f"Creator bio and goals: {user.bio.strip()}")
                    if getattr(user, "experience_level", None):
                        lines.append(f"Creator experience level: {user.experience_level}")

                recent_posts = (
                    db.query(PostAnalytics)
                    .filter(PostAnalytics.user_id == user_id)
                    .order_by(PostAnalytics.created_at.desc())
                    .limit(4)
                    .all()
                )
                recent_titles = [
                    str(row.title).strip()
                    for row in recent_posts
                    if row.title and str(row.title).strip()
                ]
                if recent_titles:
                    lines.append(
                        "Recent published titles (match tone, do not repeat): "
                        + " | ".join(recent_titles)
                    )
        except Exception:
            pass

        try:
            yt = storage.get_youtube_connection(user_id)
            channel_title = (yt or {}).get("channelTitle")
            if channel_title and str(channel_title).strip():
                lines.append(f"YouTube channel: {str(channel_title).strip()}")
        except Exception:
            pass

        try:
            memories = minds.get_persistent_memories(user_id)
            notes = [
                str(m.get("content")).strip()
                for m in memories[-6:]
                if m.get("category") in ("tenet", "preference")
                and str(m.get("content") or "").strip()
            ][:3]
            if notes:
                lines.append(
                    "Creator standing notes and voice preferences: "
                    + " | ".join(notes)
                )
        except Exception:
            pass

    if video_id:
        try:
            video = storage.get_video(video_id)
            name = str((video or {}).get("name") or "").strip()
            if name and name.lower() not in {"take.mp4", "video.mp4"}:
                lines.append(f"Source recording title: {name}")
        except Exception:
            pass

        try:
            clips = storage.list_clips(video_id)
            recent_sets: list[str] = []
            for clip in clips[-4:]:
                title = str(clip.get("title") or "").strip()
                tags = " ".join(str(t).strip() for t in (clip.get("hashtags") or []) if str(t).strip())
                if title or tags:
                    entry = f"{title} ({tags})" if title and tags else (title or tags)
                    recent_sets.append(entry)
            if recent_sets:
                lines.append(
                    "Recent clip copy and hashtags from this project "
                    "(do not repeat the same hashtag set verbatim): "
                    + " | ".join(recent_sets)
                )
        except Exception:
            pass

    return ("\n".join(lines) + "\n") if lines else ""


def build_post_copy(
    moment: dict,
    transcript: Optional[list[dict]] = None,
    user_id: Optional[str] = None,
) -> dict:
    """Return {title, caption, hashtags, tags} for a moment."""
    label = str(moment.get("label", "Moment"))
    video_id = moment.get("videoId") or None

    resolved_transcript = transcript
    if resolved_transcript is None and video_id:
        try:
            resolved_transcript = storage.get_transcript(video_id)
        except Exception:
            resolved_transcript = None

    transcript_hint = _transcript_hint(moment, resolved_transcript)
    creator_hint = _creator_profile_hint(user_id, video_id=video_id)

    if gemini.available():
        copy = gemini.propose_post_copy(moment, transcript_hint, creator_hint=creator_hint)
        if copy:
            return copy

    if minds.available():
        combined_hint = "\n".join(part for part in (transcript_hint.strip(), creator_hint.strip()) if part)
        copy = minds.write_caption(label, combined_hint)
        if copy:
            return copy

    # Neutral deterministic fallback when no AI provider is available.
    niche_word = _niche_tag(_load_user_niche(user_id))
    hashtags = list(_DEFAULT_HASHTAGS)
    tags = list(_DEFAULT_TAGS)
    if niche_word:
        hashtags.insert(0, f"#{niche_word}")
        tags.insert(0, niche_word)

    return {
        "title": label,
        "caption": f"{label}\n\nA standalone moment pulled from the full recording.",
        "hashtags": hashtags,
        "tags": tags,
    }
