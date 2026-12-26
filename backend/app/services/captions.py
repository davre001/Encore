"""Post copy — title, caption, hashtags, tags for a cut.

Minds writes it when configured; otherwise the deterministic builder mirrors
src/lib/mockEditor.ts buildClipFromMoment exactly, so an un-keyed server
produces the same copy the mock UI shows today.
"""

from typing import Optional

from . import gemini, minds

# The exact hook lines from buildClipFromMoment().
_HOOKS: dict[str, str] = {
    "Confession hook": "I failed the exam on purpose.",
    "Talking-head tip": "Three things that fixed my study week.",
    "Exam-panic rant": "Nobody talks about the 2 a.m. spiral.",
}

_HASHTAGS = ["#studyvlog", "#encore", "#creator", "#shorts"]
_TAGS = ["study", "creator"]


def _transcript_hint(moment: dict, transcript: Optional[list[dict]]) -> str:
    """A short quote of what's actually said inside the moment, for the Mind."""
    if not transcript:
        return ""
    start, end = float(moment["start"]), float(moment["end"])
    said = " ".join(
        str(seg.get("text", ""))
        for seg in transcript
        if float(seg.get("end", 0)) >= start and float(seg.get("start", 0)) <= end
    ).strip()
    return f"What is said here: \"{said[:400]}\"." if said else ""


def _creator_profile_hint(user_id: Optional[str]) -> str:
    """Return niche/bio context so post copy matches what the creator wants."""
    if not user_id:
        return ""
    try:
        from ..db import SessionLocal
        from ..models.user import User

        with SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user:
                return ""
            lines: list[str] = []
            if user.niche and user.niche.strip():
                lines.append(f"Creator niche: {user.niche.strip()}")
            if user.bio and user.bio.strip():
                lines.append(f"Creator bio and goals: {user.bio.strip()}")
            return ("\n".join(lines) + "\n") if lines else ""
    except Exception:
        return ""


def build_post_copy(
    moment: dict,
    transcript: Optional[list[dict]] = None,
    user_id: Optional[str] = None,
) -> dict:
    """Return {title, caption, hashtags, tags} for a moment."""
    label = str(moment.get("label", "Moment"))
    transcript_hint = _transcript_hint(moment, transcript)
    creator_hint = _creator_profile_hint(user_id)

    if gemini.available():
        copy = gemini.propose_post_copy(moment, transcript_hint, creator_hint=creator_hint)
        if copy:
            return copy

    if minds.available():
        combined_hint = "\n".join(part for part in (transcript_hint, creator_hint.strip()) if part)
        copy = minds.write_caption(label, combined_hint)
        if copy:
            return copy

    # Deterministic fallback — byte-for-byte with buildClipFromMoment.
    title = _HOOKS.get(label, label)
    return {
        "title": title,
        "caption": f"{title}\n\nThis was the part worth pulling out of the full take.",
        "hashtags": list(_HASHTAGS),
        "tags": list(_TAGS),
    }
