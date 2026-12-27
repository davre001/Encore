"""Gemini adapter for editor intelligence.

The service uses Gemini's REST generateContent API through httpx, so Encore can
use Gemini without adding a heavy SDK dependency. Callers should treat `None`
as a normal "fall back locally" result.
"""

import json
import logging
import mimetypes
import os
import re
import time
from contextvars import ContextVar
from typing import Callable, Optional

import httpx

from ..config import GEMINI_API_KEY, GEMINI_MODEL_TEXT, GEMINI_MODEL_VIDEO
from . import editorial_dna, ffmpeg

log = logging.getLogger("uvicorn.error.encore.gemini")
_LAST_ERROR: ContextVar[Optional[dict]] = ContextVar("gemini_last_error", default=None)

LANGUAGE_LABELS = {
    "en": "English",
    "fr": "French",
    "es": "Spanish",
    "pt": "Portuguese",
    "de": "German",
    "it": "Italian",
    "ar": "Arabic",
    "hi": "Hindi",
}


def _moment_count_guidance(span: float) -> tuple[int, int, str]:
    if span < 45:
        return 1, 3, "short takes under 45 seconds usually have 1 to 3 strong moments"
    if span < 120:
        return 3, 6, "takes from 45 seconds to 2 minutes usually have 3 to 6 strong moments"
    return 5, 10, "takes over 2 minutes usually have 5 to 10 strong moments"


def available() -> bool:
    return bool(GEMINI_API_KEY)


def clear_last_error() -> None:
    _LAST_ERROR.set(None)


def last_error() -> Optional[dict]:
    error = _LAST_ERROR.get()
    return dict(error) if error else None


def _classify_error(exc: Exception) -> dict:
    text = str(exc)
    lowered = text.lower()
    status_code = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
    if status_code is not None:
        return (
            {"errorType": "quota", "message": "Rate limit error"}
            if status_code == 429
            else {"errorType": "api", "message": "API error"}
        )
    if "429" in text or "too many requests" in lowered:
        return {
            "errorType": "quota",
            "message": "Rate limit error",
        }
    if (
        isinstance(exc, (httpx.TimeoutException, TimeoutError))
        or "timeout" in lowered
        or "timed out" in lowered
    ):
        return {
            "errorType": "timeout",
            "message": "Timeout error",
        }
    if isinstance(exc, (httpx.NetworkError, httpx.RemoteProtocolError, httpx.ProxyError)) or any(
        word in lowered
        for word in ("connect", "network", "disconnected", "getaddrinfo", "name or service not known", "dns")
    ):
        return {
            "errorType": "network",
            "message": "AI connection error",
        }
    if "500" in text or "503" in text or "server error" in lowered:
        return {
            "errorType": "api",
            "message": "API error",
        }
    return {
        "errorType": "api",
        "message": "API error",
    }


def _set_error(exc: Exception, operation: str = "request") -> None:
    _LAST_ERROR.set(_classify_error(exc))
    # The exception class matters: several httpx timeouts have no message.
    # Never log the resumable upload URL, which may contain credentials.
    status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
    detail = str(exc)
    if isinstance(exc, httpx.HTTPStatusError):
        try:
            payload = exc.response.json()
            detail = str(payload.get("error", {}).get("message", ""))
        except (ValueError, AttributeError):
            detail = ""
    detail = re.sub(r"https?://\S+", "[URL]", detail)
    if GEMINI_API_KEY:
        detail = detail.replace(GEMINI_API_KEY, "[REDACTED]")
    log.warning(
        "Gemini %s failed: %s status=%s detail=%s",
        operation, type(exc).__name__, status, detail[:500],
    )


def _extract_text(payload: dict) -> str:
    try:
      parts = payload["candidates"][0]["content"]["parts"]
    except (KeyError, IndexError, TypeError):
      return ""
    out: list[str] = []
    for part in parts:
        text = part.get("text") if isinstance(part, dict) else None
        if isinstance(text, str):
            out.append(text)
    return "\n".join(out).strip()


def _json_from_text(text: str):
    text = text.strip()
    if not text:
        return None
    if "```" in text:
        for part in text.split("```"):
            chunk = part.strip()
            if chunk.lower().startswith("json"):
                chunk = chunk[4:].strip()
            if chunk.startswith(("{", "[")):
                try:
                    return json.loads(chunk)
                except ValueError:
                    pass
    try:
        return json.loads(text)
    except ValueError:
        pass
    match = re.search(r"\{.*\}", text, re.S)
    if match:
        try:
            return json.loads(match.group(0))
        except ValueError:
            return None
    return None


def _mime_type(path: str) -> str:
    return mimetypes.guess_type(path)[0] or "video/mp4"


def _gemini_file_record(payload: dict) -> dict:
    file_record = payload.get("file") if isinstance(payload, dict) else None
    return file_record if isinstance(file_record, dict) else payload


def _sleep_before_retry(attempt: int) -> None:
    time.sleep(2 + attempt * 3)


def _upload_video_file(path: str, timeout_s: float = 180.0) -> Optional[dict]:
    if not available() or not os.path.isfile(path):
        return None

    mime_type = _mime_type(path)
    size = os.path.getsize(path)
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            start = httpx.post(
                "https://generativelanguage.googleapis.com/upload/v1beta/files",
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY,
                    "X-Goog-Upload-Protocol": "resumable",
                    "X-Goog-Upload-Command": "start",
                    "X-Goog-Upload-Header-Content-Length": str(size),
                    "X-Goog-Upload-Header-Content-Type": mime_type,
                },
                json={"file": {"display_name": os.path.basename(path)}},
                timeout=45.0,
            )
            start.raise_for_status()
            upload_url = start.headers.get("x-goog-upload-url")
            if not upload_url:
                log.warning("Gemini video upload did not return an upload URL")
                return None

            with open(path, "rb") as handle:
                uploaded = httpx.post(
                    upload_url,
                    headers={
                        "Content-Length": str(size),
                        "X-Goog-Upload-Offset": "0",
                        "X-Goog-Upload-Command": "upload, finalize",
                    },
                    content=handle,
                    timeout=timeout_s,
                )
            uploaded.raise_for_status()
            record = _gemini_file_record(uploaded.json())
            record.setdefault("mime_type", mime_type)
            record.setdefault("mimeType", mime_type)
            return record
        except Exception as exc:
            _set_error(exc, "video upload")
            last_error = exc
            log.warning(
                "Gemini video upload attempt %s failed: %s",
                attempt + 1,
                exc,
            )
            if attempt < 2:
                _sleep_before_retry(attempt)
    log.warning("Gemini video upload unavailable after retries: %s", last_error)
    return None


def _wait_file_active(file_record: dict, timeout_s: float = 120.0) -> Optional[dict]:
    name = file_record.get("name")
    if not name:
        return file_record

    deadline = time.monotonic() + timeout_s
    current = file_record
    while time.monotonic() < deadline:
        state = str(current.get("state") or "").upper()
        if state in {"ACTIVE", "SUCCEEDED"}:
            return current
        if state == "FAILED":
            log.warning("Gemini video processing failed for %s", name)
            return None
        try:
            response = httpx.get(
                f"https://generativelanguage.googleapis.com/v1beta/{name}",
                headers={"x-goog-api-key": GEMINI_API_KEY},
                timeout=30.0,
            )
            response.raise_for_status()
            current = _gemini_file_record(response.json())
        except Exception as exc:
            _set_error(exc, "video processing")
            log.warning("Gemini video processing status unavailable: %s", exc)
            return None
        time.sleep(3)
    _set_error(TimeoutError("Gemini video processing timed out"))
    log.warning("Gemini video processing timed out for %s", name)
    return None


def _generate_json_from_video_file(
    *,
    file_record: dict,
    prompt: str,
    schema: dict,
    timeout_s: float = 120.0,
    processing_mode: str = "AGENTIC",
    system_instruction: Optional[str] = None,
    on_progress: Optional[Callable[[str, int], None]] = None,
) -> Optional[dict]:
    uri = file_record.get("uri")
    mime_type = file_record.get("mime_type") or file_record.get("mimeType") or "video/mp4"
    if not uri:
        return None
    url = (
        "https://generativelanguage.googleapis.com/v1beta/"
        f"models/{GEMINI_MODEL_VIDEO}:streamGenerateContent?alt=sse"
    )
    body: dict = {
        "contents": [
            {
                "parts": [
                    {
                        "file_data": {
                            "file_uri": uri,
                            "mime_type": mime_type,
                        },
                        "media_processing": processing_mode,
                    },
                    {"text": prompt},
                ]
            }
        ],
        "generationConfig": {
            "response_mime_type": "application/json",
            "response_schema": schema,
        },
    }
    if system_instruction:
        body["system_instruction"] = {"parts": [{"text": system_instruction}]}
    last_error: Exception | None = None
    deadline = time.monotonic() + 360.0
    for attempt in range(3):
        try:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Video review exceeded its time limit")
            text_chunks: list[str] = []
            with httpx.stream(
                "POST", url,
                headers={"Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY},
                json=body,
                timeout=httpx.Timeout(min(timeout_s, remaining), connect=min(20.0, remaining)),
            ) as response:
                if not response.is_success:
                    response.read()
                response.raise_for_status()
                last_update = 0.0
                for line in response.iter_lines():
                    now = time.monotonic()
                    if now >= deadline:
                        raise TimeoutError("Video review exceeded its time limit")
                    if not line.startswith("data:"):
                        continue
                    event_data = line[5:].strip()
                    if event_data == "[DONE]":
                        break
                    payload = json.loads(event_data)
                    if payload.get("error"):
                        raise RuntimeError("AI stream returned an error")
                    for candidate in payload.get("candidates", []):
                        for part in candidate.get("content", {}).get("parts", []):
                            if isinstance(part.get("text"), str) and not part.get("thought"):
                                text_chunks.append(part["text"])
                    if on_progress and now - last_update >= 5:
                        on_progress("Watching the video for standout moments.", 68)
                        last_update = now
            data = _json_from_text("".join(text_chunks))
            if not isinstance(data, dict):
                raise ValueError("Video review returned no usable moments response")
            clear_last_error()
            return data
        except Exception as exc:
            _set_error(exc, "video generation")
            last_error = exc
            log.warning(
                "Gemini generateContent video attempt %s failed: %s",
                attempt + 1,
                exc,
            )
            retryable = isinstance(exc, httpx.TransportError) or (
                isinstance(exc, httpx.HTTPStatusError)
                and exc.response.status_code in {408, 500, 502, 503, 504}
            )
            if not retryable:
                break
            if attempt < 2:
                if on_progress:
                    on_progress("Retrying the video review.", 68)
                _sleep_before_retry(attempt)
    log.warning("Gemini generateContent video unavailable after retries: %s", last_error)
    return None


def _generate_json(
    prompt: str,
    schema: dict,
    timeout_s: float = 45.0,
    system_instruction: Optional[str] = None,
):
    clear_last_error()
    if not available():
        return None
    url = (
        "https://generativelanguage.googleapis.com/v1beta/"
        f"models/{GEMINI_MODEL_TEXT}:generateContent"
    )
    body: dict = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "response_mime_type": "application/json",
            "response_schema": schema,
        },
    }
    if system_instruction:
        body["system_instruction"] = {"parts": [{"text": system_instruction}]}
    try:
        response = httpx.post(
            url,
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": GEMINI_API_KEY,
            },
            json=body,
            timeout=timeout_s,
        )
        response.raise_for_status()
    except Exception as exc:
        _set_error(exc, "structured generation")
        log.warning("Gemini caption generation unavailable: %s", exc)
        return None
    return _json_from_text(_extract_text(response.json()))


def translate_cues(texts: list[str], label: str) -> Optional[list[str]]:
    """The same cues in another language, one per input, or None.

    Translation is the one thing a transcript cannot supply: the timings are
    already heard and must not be touched, so this asks for text only, in the
    same order and the same count, and the caller keeps every start/end it
    already has.
    """
    lines = [str(text).strip() for text in texts if str(text).strip()]
    if not lines or not available():
        return None
    schema = {
        "type": "object",
        "properties": {"lines": {"type": "array", "items": {"type": "string"}}},
        "required": ["lines"],
    }
    prompt = (
        f"Translate these on-video subtitle lines into {label}.\n"
        f"Return exactly {len(lines)} lines, in the same order, one per input.\n"
        "Keep each line as short as the original so it fits comfortably on a phone "
        "screen, preserve natural phrasing and punctuation, and do not add "
        "commentary, numbering or quotation marks.\n\n"
        + "\n".join(lines)
    )
    data = _generate_json(
        prompt,
        schema,
        system_instruction=editorial_dna.system_instruction_for("captions"),
    )
    if not isinstance(data, dict) or not isinstance(data.get("lines"), list):
        return None
    out = [str(item).strip() for item in data["lines"]]
    return out if len(out) == len(lines) and all(out) else None


def generate_text(
    prompt: str,
    timeout_s: float = 45.0,
    system_instruction: Optional[str] = None,
) -> Optional[str]:
    clear_last_error()
    if not available():
        return None
    url = (
        "https://generativelanguage.googleapis.com/v1beta/"
        f"models/{GEMINI_MODEL_TEXT}:generateContent"
    )
    body: dict = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.7,
            "maxOutputTokens": 600,
        },
    }
    if system_instruction:
        body["system_instruction"] = {"parts": [{"text": system_instruction}]}
    # Retry the provider call inside the adapter: the route has already saved
    # the creator's message. Replaying the route would duplicate that message.
    # Keep the recovery budget below the frontend's 180-second proxy timeout.
    deadline = time.monotonic() + min(120.0, max(0.0, timeout_s) * 3 + 7.0)
    for attempt in range(3):
        remaining = deadline - time.monotonic()
        if remaining <= 0 or timeout_s <= 0:
            _set_error(TimeoutError("Chat reply exceeded its time limit"), "text generation")
            break
        try:
            response = httpx.post(
                url,
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": GEMINI_API_KEY,
                },
                json=body,
                timeout=httpx.Timeout(
                    min(timeout_s, remaining), connect=min(10.0, remaining),
                ),
            )
            response.raise_for_status()
            text = _extract_text(response.json()).strip()
            if not text:
                raise ValueError("AI returned no chat reply")
            clear_last_error()
            return text
        except Exception as exc:
            _set_error(
                exc, f"text generation model={GEMINI_MODEL_TEXT} attempt={attempt + 1}/3",
            )
            retryable = isinstance(exc, httpx.TransportError) or (
                isinstance(exc, httpx.HTTPStatusError)
                and exc.response.status_code in {408, 500, 502, 503, 504}
            )
            if not retryable or attempt == 2:
                break
            if deadline - time.monotonic() <= 2 + attempt * 3:
                break
            _sleep_before_retry(attempt)
    log.warning("Gemini text generation unavailable after recovery: model=%s", GEMINI_MODEL_TEXT)
    return None


def chat_reply(
    *,
    text: str,
    context: str = "",
    memories: Optional[list[dict]] = None,
    history: Optional[list[dict]] = None,
) -> Optional[str]:
    memory_lines = "\n".join(
        f"- {item.get('content')}"
        for item in (memories or [])[-6:]
        if str(item.get("content", "")).strip()
    )
    history_lines = "\n".join(
        f"{'Creator' if item.get('role') == 'you' else 'Encore'}: {item.get('text')}"
        for item in (history or [])[-8:]
        if str(item.get("text", "")).strip()
    )
    prompt = (
        "You are Encore, a concise AI video editing partner inside a creator's editor.\n"
        "Use the project context as the source of truth. Know whether a video is imported, "
        "whether moments exist, whether cuts exist, and whether anything is already posted.\n"
        "Be strict and factual: correct the creator when their assumption is wrong, vague, "
        "or conflicts with the current editor state. Do not simply mirror their wording.\n"
        "If the creator asks to start or find hit moments and a video is imported, say that "
        "the editor should scan the imported take for standout moments. If no video is imported, "
        "stay friendly and conversational: answer normal questions normally, but for editing actions explain that a video is needed before that action can run.\n"
        "Do not ask forced either/or questions when the current state already decides the next step.\n"
        "Do not claim you performed an action unless the context says it is already done; for real "
        "editing actions, describe the correct action plainly and let the editor tools execute it.\n"
        "Keep replies practical, specific, and short.\n\n"
        f"Project context:\n{context or 'No extra project context.'}\n\n"
        f"Persistent memory:\n{memory_lines or 'No saved preferences yet.'}\n\n"
        f"Recent chat:\n{history_lines or 'No recent chat.'}\n\n"
        f"Creator message:\n{text}"
    )
    return generate_text(
        prompt,
        system_instruction=editorial_dna.system_instruction_for("chat"),
    )


def _ai_lessons_block() -> str:
    """Format persisted AI improvement notes from past flop reviews."""
    try:
        from . import playbook
        lessons = playbook.get_ai_lessons(limit=8)
    except Exception:
        lessons = []
    if not lessons:
        return ""
    bullets = "\n".join(f"- {note}" for note in lessons)
    return (
        "\nLessons noted from past videos that underperformed — actively apply these "
        "improvements on this video:\n"
        f"{bullets}\n"
    )


def propose_post_copy(
    moment: dict,
    transcript_hint: str = "",
    creator_hint: str = "",
) -> Optional[dict]:
    label = str(moment.get("label") or "Moment").strip()
    reason = str(moment.get("reason") or "").strip()
    start = float(moment.get("start") or 0)
    end = float(moment.get("end") or 0)
    schema = {
        "type": "object",
        "properties": {
            "title": {"type": "string"},
            "caption": {"type": "string"},
            "hashtags": {
                "type": "array",
                "items": {"type": "string"},
            },
            "tags": {
                "type": "array",
                "items": {"type": "string"},
            },
        },
        "required": ["title", "caption", "hashtags", "tags"],
    }
    prompt = (
        "Act as a social media manager preparing platform-ready YouTube Shorts publishing copy for this creator's cut.\n"
        "Treat each field as a distinct job:\n"
        "- title: Under 70 characters, search-friendly and curiosity-driven without clickbait, central subject or value near the beginning.\n"
        "- caption: YouTube description (1-2 short paragraphs) in the creator's voice with natural discovery keywords and specific clip context. No keyword stuffing, generic filler, fabricated claims, or mentioning the editing tool.\n"
        "- hashtags: 4-7 relevant hashtags combining niche/topic tags with broader discovery terms. Use trends only if they accurately describe this clip and niche. Vary from recent clips.\n"
        "- tags: 5-10 plain YouTube search tags matching what interested viewers search for (include global or regional terms only when supported by the clip, language, or audience).\n"
        "If live trend data is unavailable, use evergreen niche keywords and never claim they are trending.\n\n"
        f"Moment label: {label}\n"
        f"Timestamp: {start:.1f}-{end:.1f}s\n"
        f"Why it hits: {reason or 'Strong standalone beat.'}\n"
        f"{creator_hint or ''}"
        f"{transcript_hint or ''}"
        f"{_ai_lessons_block()}"
    )
    data = _generate_json(
        prompt,
        schema,
        timeout_s=45.0,
        system_instruction=editorial_dna.system_instruction_for("post_copy"),
    )
    if not isinstance(data, dict):
        return None
    title = str(data.get("title") or label).strip()
    caption = str(data.get("caption") or "").strip()
    hashtags = data.get("hashtags")
    tags = data.get("tags")
    if not title or not caption:
        return None
    clean_hashtags = []
    if isinstance(hashtags, list):
        for tag in hashtags[:10]:
            value = str(tag).strip()
            if not value:
                continue
            clean_hashtags.append(value if value.startswith("#") else f"#{value}")
    clean_tags = [str(tag).strip() for tag in tags[:10] if str(tag).strip()] if isinstance(tags, list) else []
    return {
        "title": title[:90],
        "caption": caption,
        "hashtags": clean_hashtags,
        "tags": clean_tags,
    }


def propose_caption_segments(
    *,
    title: str,
    caption: str,
    start: float,
    end: float,
    language: str,
    transcript: Optional[list[dict]] = None,
) -> Optional[list[dict]]:
    label = LANGUAGE_LABELS.get(language, "English")
    schema = {
        "type": "object",
        "properties": {
            "segments": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "start": {"type": "number"},
                        "end": {"type": "number"},
                        "text": {"type": "string"},
                    },
                    "required": ["start", "end", "text"],
                },
            }
        },
        "required": ["segments"],
    }
    transcript_lines = ""
    if transcript:
        transcript_lines = "\n".join(
            f"[{float(seg.get('start', 0)):.2f}-{float(seg.get('end', 0)):.2f}] {seg.get('text', '')}"
            for seg in transcript[:120]
            if str(seg.get("text", "")).strip()
        )
    source = (
        f"Speech transcript:\n{transcript_lines}\n\n"
        if transcript_lines
        else f"Reference copy: {caption}\n\n"
    )
    prompt = (
        f"Create accurate on-video subtitles in {label} for a social video clip.\n"
        f"The clip timeline starts at {start:.2f}s and ends at {end:.2f}s.\n"
        f"Title/context: {title}\n"
        f"{source}"
        "Return caption segments that follow the spoken speech beat by beat. "
        "Each segment must stay within the clip start/end, use absolute timeline "
        "seconds, never appear before the speaker says the words, use natural "
        "sentence case with meaningful punctuation, and stay short enough for "
        "1 to 2 clean readable lines on screen."
    )
    data = _generate_json(
        prompt,
        schema,
        system_instruction=editorial_dna.system_instruction_for("captions"),
    )
    if not isinstance(data, dict) or not isinstance(data.get("segments"), list):
        return None
    out: list[dict] = []
    for item in data["segments"]:
        if not isinstance(item, dict):
            continue
        try:
            a = float(item["start"])
            b = float(item["end"])
        except (KeyError, TypeError, ValueError):
            continue
        text = str(item.get("text", "")).strip()
        if not text:
            continue
        a = max(start, min(end, a))
        b = max(a + 0.2, min(end, b))
        if b <= end and b > a:
            out.append({"start": a, "end": b, "text": text})
    return out or None


def _clamp_score(value: object) -> float:
    """Normalize a model-supplied 0-100 strength rating; 0 when absent/unusable."""
    try:
        return round(max(0.0, min(100.0, float(value))), 1)
    except (TypeError, ValueError):
        return 0.0


def _normalize_moment_rows(rows: object, span: float) -> Optional[list[dict]]:
    if not isinstance(rows, list):
        return None
    out: list[dict] = []
    seen: set[tuple[int, int]] = set()
    for item in rows:
        if not isinstance(item, dict):
            continue
        try:
            start = max(0.0, float(item["start"]))
            end = min(span, float(item["end"]))
        except (KeyError, TypeError, ValueError):
            continue
        if end <= start + 0.8:
            continue
        if end - start > min(90.0, max(12.0, span * 0.6)):
            continue
        key = (round(start), round(end))
        if key in seen:
            continue
        seen.add(key)
        out.append(
            {
                "start": start,
                "end": end,
                "label": str(item.get("label") or "Moment").strip()[:80] or "Moment",
                "reason": str(
                    item.get("reason") or "Detected by watching the uploaded video."
                ).strip()[:240],
                "score": _clamp_score(item.get("score")),
            }
        )
    # Best-first so callers that take the first N get the strongest beats.
    out.sort(key=lambda row: row["score"], reverse=True)
    return out or None


def propose_video_moments(
    src_path: str,
    transcript: Optional[list[dict]],
    span: float,
    on_progress: Optional[Callable[[str, int], None]] = None,
) -> Optional[list[dict]]:
    clear_last_error()
    started = time.monotonic()
    if on_progress:
        on_progress("Preparing the video for review.", 48)
    review_path = ffmpeg.analysis_proxy(src_path)
    log.info("Video review preparation took %.1fs", time.monotonic() - started)
    started = time.monotonic()
    if on_progress:
        on_progress("Sending the video for analysis.", 54)
    uploaded = _upload_video_file(review_path)
    log.info("Video review upload took %.1fs", time.monotonic() - started)
    if not uploaded:
        return None
    started = time.monotonic()
    if on_progress:
        on_progress("Processing the video for review.", 60)
    active_file = _wait_file_active(uploaded)
    log.info("Video review processing took %.1fs", time.monotonic() - started)
    if not active_file:
        return None

    transcript_lines = ""
    if transcript:
        transcript_lines = "\n".join(
            f"[{float(seg.get('start', 0)):.1f}-{float(seg.get('end', 0)):.1f}] {seg.get('text', '')}"
            for seg in transcript[:500]
            if str(seg.get("text", "")).strip()
        )
    transcript_context = (
        f"\nOptional speech transcript for timestamp cross-checking:\n{transcript_lines}\n"
        if transcript_lines
        else ""
    )
    min_moments, max_moments, count_note = _moment_count_guidance(span)
    prompt = (
        f"Watch this full {span:.1f}s video and find the moments that work as intentional standalone short clips.\n"
        "Use a balanced 3-way selection lens adapted to the creator, content, and audience: "
        "strongest message or insight, most entertaining or emotionally interesting moments, "
        "and strongest narrative arc with payoff.\n"
        "Apply very aggressive dialogue trimming at clip boundaries: cut dead air, unnecessary "
        "breaths, filler pauses, greetings, throat-clearing, logo intros, and repeated wording. "
        "Keep a pause only when it clearly carries tension, emotion, humor, emphasis, or "
        "comprehension. Never start or end mid-word or trim out context that alters meaning.\n"
        "Respect variable pacing: let fast sections move tightly and give strong reveals, "
        "reactions, or statements room to breathe. Do not split the video evenly or fill a quota. "
        "Do not pick sections merely because they are loud or hyped.\n"
        f"Find every distinct usable beat: {count_note}. Aim for {min_moments} to "
        f"{max_moments} moments when the content supports it, but return fewer if only "
        "fewer sections are genuinely strong. Use exact timestamps from the video.\n"
        f"{transcript_context}"
        f"{_ai_lessons_block()}\n"
        "Rate each moment's standalone editorial strength from 0 to 100: balanced message, "
        "emotional pull, narrative payoff, tight opening strength (without clickbait or "
        "manufactured hype), and visual credibility. Be discriminating: reserve 85+ for "
        "genuinely strong beats and spread the rest lower. Return the moments ordered strongest first.\n"
        "Return only JSON in this shape: "
        '{"moments":[{"start":0.0,"end":0.0,"label":"short label","score":0,'
        '"reason":"why this exact section hits"}]}'
    )
    schema = {
        "type": "object",
        "properties": {
            "moments": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "start": {"type": "number"},
                        "end": {"type": "number"},
                        "label": {"type": "string"},
                        "score": {"type": "number"},
                        "reason": {"type": "string"},
                    },
                    "required": ["start", "end", "label", "score", "reason"],
                },
            }
        },
        "required": ["moments"],
    }
    if on_progress:
        on_progress("Watching the video for standout moments.", 68)
    started = time.monotonic()
    data = _generate_json_from_video_file(
        file_record=active_file,
        prompt=prompt,
        schema=schema,
        processing_mode="STATIC" if span < 300 else "AGENTIC",
        system_instruction=editorial_dna.system_instruction_for("moments"),
        on_progress=on_progress,
    )
    log.info("Video moment review took %.1fs", time.monotonic() - started)
    if isinstance(data, dict):
        clear_last_error()
    rows = data.get("moments") if isinstance(data, dict) else None
    return _normalize_moment_rows(rows, span)


def diagnose_flop(
    *,
    src_path: Optional[str],
    views: int,
    median: int,
    likes: int = 0,
    comments: int = 0,
    transcript: Optional[list[dict]] = None,
    verdict: str = "flop",
) -> Optional[dict]:
    """Watch the actual video and review its YouTube analytics to explain in
    plain English what went wrong (for flops) or what can be improved (for mid
    videos) across editing, camera/framing, lighting, audio, delivery,
    scripting, or captions. Also notes any AI-side improvements for future videos.
    """
    if not available():
        return None

    transcript_lines = ""
    if transcript:
        transcript_lines = "\n".join(
            f"[{float(seg.get('start', 0)):.1f}-{float(seg.get('end', 0)):.1f}] {seg.get('text', '')}"
            for seg in transcript[:180]
            if str(seg.get("text", "")).strip()
        )
    transcript_block = (
        f"\nWhat is said in the video:\n{transcript_lines}\n" if transcript_lines else ""
    )

    stats_block = (
        f"Verdict: {verdict}\n"
        f"YouTube views: {views}\n"
        f"Channel median views: {median}\n"
        f"Likes: {likes}, Comments: {comments}\n"
    )

    goal_block = (
        "This video landed in the middle ('mid') — it did okay, not a flop, not a breakout hit.\n"
        '- "reasons": 2 to 3 short, plain-English sentences saying what kept it from breaking out bigger.\n'
        '- "suggestions": 3 to 4 short, plain-English, practical things to improve so the next video becomes a hit.\n'
        if verdict == "mid"
        else "This video flopped and didn't reach the audience.\n"
        '- "reasons": 3 to 4 short, plain-English sentences saying what specifically held this video back from reaching people.\n'
        '- "suggestions": 3 to 4 short, plain-English, practical things to change on a recut or the next shoot.\n'
    )

    prompt = (
        "Watch this video carefully from start to finish and look at its YouTube numbers.\n"
        f"{stats_block}"
        f"{transcript_block}\n"
        "STRICT RULES:\n"
        "- Do NOT judge, mention, or complain about the video's file name or title.\n"
        "- Speak in plain, everyday English — like an honest friend who edits videos. "
        "Do NOT use marketing buzzwords like 'curiosity gap', 'pattern interrupt', "
        "'bounce rate', 'benefit-driven hook', or 'retention metrics'.\n"
        "- Base every point on what you actually see and hear in the video: "
        "how the first couple of seconds look and sound, the pacing and cuts, "
        "camera framing and movement, lighting and background, audio clarity, "
        "what the person says and how they say it, and any on-screen captions.\n\n"
        f"{goal_block}"
        "Return ONLY JSON with three lists:\n"
        '- "reasons": list of strings\n'
        '- "suggestions": list of strings\n'
        '- "aiImprovements": 0 to 3 short, plain-English notes ONLY if something the AI editor did can be improved on future videos (such as caption readability/placement, cut start/end timing, moment choice, or post copy/hashtags). Leave empty [] if the issue was purely filming/lighting/delivery.'
    )

    schema = {
        "type": "object",
        "properties": {
            "reasons": {"type": "array", "items": {"type": "string"}},
            "suggestions": {"type": "array", "items": {"type": "string"}},
            "aiImprovements": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["reasons", "suggestions", "aiImprovements"],
    }

    watched_video = False
    data = None
    if src_path and os.path.isfile(src_path):
        try:
            review_path = ffmpeg.analysis_proxy(src_path)
            uploaded = _upload_video_file(review_path, timeout_s=120.0)
            active_file = _wait_file_active(uploaded, timeout_s=90.0) if uploaded else None
            if active_file:
                data = _generate_json_from_video_file(
                    file_record=active_file,
                    prompt=prompt,
                    schema=schema,
                    processing_mode="STATIC",
                    system_instruction=editorial_dna.system_instruction_for("review"),
                )
                if isinstance(data, dict):
                    watched_video = True
        except Exception as exc:
            log.warning("Gemini video flop diagnosis fell back to text: %s", exc)

    if not isinstance(data, dict):
        data = _generate_json(
            prompt,
            schema,
            timeout_s=45.0,
            system_instruction=editorial_dna.system_instruction_for("review"),
        )

    if not isinstance(data, dict):
        return None

    reasons = [str(r).strip() for r in (data.get("reasons") or []) if str(r).strip()]
    suggestions = [str(s).strip() for s in (data.get("suggestions") or []) if str(s).strip()]
    ai_improvements = [
        str(item).strip() for item in (data.get("aiImprovements") or []) if str(item).strip()
    ]
    if not reasons and not suggestions:
        return None

    return {
        "reasons": reasons[:5],
        "suggestions": suggestions[:5],
        "ai_improvements": ai_improvements[:3],
        "watched_video": watched_video,
    }


def propose_moments(transcript: list[dict], span: float) -> Optional[list[dict]]:
    lines = "\n".join(
        f"[{float(seg.get('start', 0)):.1f}-{float(seg.get('end', 0)):.1f}] {seg.get('text', '')}"
        for seg in transcript[:400]
        if str(seg.get("text", "")).strip()
    )
    if not lines:
        return None
    schema = {
        "type": "object",
        "properties": {
            "moments": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "start": {"type": "number"},
                        "end": {"type": "number"},
                        "label": {"type": "string"},
                        "score": {"type": "number"},
                        "reason": {"type": "string"},
                    },
                    "required": ["start", "end", "label", "score", "reason"],
                },
            }
        },
        "required": ["moments"],
    }
    min_moments, max_moments, count_note = _moment_count_guidance(span)
    prompt = (
        f"Find every real standalone highlight moment from this {span:.0f}s video transcript.\n"
        f"Count guidance: {count_note}. Aim for {min_moments} to {max_moments} moments "
        "when the transcript supports it, but return fewer if only fewer sections are strong.\n"
        f"{lines}\n\n"
        "Use only the transcript timing. Do not invent topics or split evenly. Balance "
        "strongest message or insight, most entertaining or emotionally interesting moments, "
        "and strongest narrative payoff. Trim dialogue boundaries very aggressively (cut dead "
        "air, filler pauses, and unnecessary breaths; preserve pauses only for tension, emotion, "
        "humor, emphasis, or comprehension). Keep enough context so no statement is misleading "
        "and end on a completed thought. Include a clear label and concrete reason.\n"
        "Rate each moment's standalone editorial strength from 0 to 100 without rewarding "
        "empty hype. Be discriminating: reserve 85+ for genuinely strong beats. "
        "Return them ordered strongest first.\n"
        "Format as JSON: "
        '{"moments":[{"start":0.0,"end":0.0,"label":"string","score":0,"reason":"string"}]}'
    )
    data = _generate_json(
        prompt,
        schema,
        timeout_s=60.0,
        system_instruction=editorial_dna.system_instruction_for("moments"),
    )
    rows = data.get("moments") if isinstance(data, dict) else None
    return _normalize_moment_rows(rows, span)
