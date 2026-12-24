"""Post grading — turns a view count into a hit/mid/flop verdict and note.

Mirrors src/lib/mockEditor.ts buildPostCheck and the ANALYTICS_MEDIAN grading
from src/lib/mockAnalytics.ts, so the verdict, note, and recut hook are exactly
what the mock produced.
"""

from ..config import ANALYTICS_MEDIAN, VERDICT_MIN_AGE_MS


def simulated_views(clip: dict) -> int:
    """Deterministic view count — the "failed" hook is the breakout, like the mock."""
    return 12400 if "failed" in str(clip.get("title", "")).lower() else 410


def too_early(created_at_ms: int | None, now_ms: int, min_age_ms: int = VERDICT_MIN_AGE_MS) -> bool:
    """Whether a post is too young for its view count to mean anything.

    A post with no recorded creation time is never treated as young: legacy rows
    would otherwise be locked out of grading forever.
    """
    if not created_at_ms:
        return False
    return now_ms - int(created_at_ms) < min_age_ms


def build_pending_check(clip: dict, post_id: str, views: int, age_ms: int) -> dict:
    """A check result for a post that is still too fresh to grade.

    No verdict and no recut hook: there is nothing yet to judge, and inventing
    one is what produced "0 views. Flop." seconds after an upload.
    """
    hours = max(age_ms / 3_600_000, 0.0)
    minutes = int(age_ms / 60_000)
    # Just-posted reads as "0.0h", so minutes carry the wait when it is under an
    # hour — and under a minute says so rather than reporting "0 minutes".
    if hours < 1:
        if minutes < 1:
            lived = "less than a minute"
        else:
            lived = f"{minutes} minute" + ("" if minutes == 1 else "s")
    else:
        lived = f"{hours:.1f} hours"
    return {
        "postId": post_id,
        "clipId": clip["id"],
        "views": views,
        "median": ANALYTICS_MEDIAN,
        "verdict": "pending",
        "note": (
            f"Live for {lived}. YouTube needs a few hours before a view count "
            "means anything, so this one is not graded yet."
        ),
    }


_EXPERIENCE_TIERS: dict[str, tuple[int, float]] = {
    "new": (50, 0.35),
    "intermediate": (300, 0.60),
    "expert": (1000, 1.00),
}


def effective_baseline(
    channel_median: int = 0,
    experience_level: str = "new",
    subscriber_count: int = 0,
) -> int:
    """Compute the expected view baseline blending experience tier, subscribers, and channel median."""
    floor, mult = _EXPERIENCE_TIERS.get(experience_level or "new", _EXPERIENCE_TIERS["new"])
    profile_baseline = max(floor, int(max(0, int(subscriber_count or 0)) * mult))
    if channel_median and channel_median > 0:
        return max(10, int(0.5 * channel_median + 0.5 * profile_baseline))
    return profile_baseline


def grade(
    views: int,
    median: int = ANALYTICS_MEDIAN,
    *,
    experience_level: str | None = None,
    subscriber_count: int | None = None,
) -> str:
    if views <= 0:
        return "flop"
    if experience_level is not None or subscriber_count is not None:
        ref = effective_baseline(
            median,
            experience_level or "new",
            subscriber_count or 0,
        )
    else:
        ref = median if median > 0 else ANALYTICS_MEDIAN
    if views >= ref * 2:
        return "hit"
    if views < ref * 0.4:
        return "flop"
    return "mid"


def build_post_check(
    clip: dict,
    post_id: str,
    views: int,
    median: int | None = None,
    experience_level: str | None = None,
    subscriber_count: int | None = None,
) -> dict:
    """Assemble a PostCheck dict (camelCase) from a clip + its view count."""
    effective_median = (
        median if (median is not None and median > 0) else ANALYTICS_MEDIAN
    )
    verdict = grade(
        views,
        effective_median,
        experience_level=experience_level,
        subscriber_count=subscriber_count,
    )
    note = {
        "hit": "Outperformed your target baseline. Keep this hook style.",
        "flop": "Under your target baseline. Review what went wrong and try a stronger cut.",
        "mid": "Close to your target baseline. Worth tightening the opening or pacing.",
    }[verdict]
    check = {
        "postId": post_id,
        "clipId": clip["id"],
        "views": views,
        "median": effective_median,
        "verdict": verdict,
        "note": note,
    }
    if verdict == "flop":
        # Curly quotes verbatim from buildPostCheck().
        check["recutHook"] = "Story-first open: “Nobody talks about the 2 a.m. spiral.”"
    return check
