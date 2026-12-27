import json
import unittest
from contextlib import contextmanager
from unittest.mock import patch

import httpx

from app.services import captions, editorial_dna, gemini


class EditorialDnaTests(unittest.TestCase):
    def setUp(self):
        gemini.clear_last_error()
        self.text_url = (
            "https://generativelanguage.googleapis.com/v1beta/"
            f"models/{gemini.GEMINI_MODEL_TEXT}:generateContent"
        )
        self.video_url = (
            "https://generativelanguage.googleapis.com/v1beta/"
            f"models/{gemini.GEMINI_MODEL_VIDEO}:streamGenerateContent?alt=sse"
        )
        self.file_record = {"uri": "https://example.com/video", "mimeType": "video/mp4"}

    def _json_response(self, payload: dict):
        return httpx.Response(
            200,
            request=httpx.Request("POST", self.text_url),
            json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]},
        )

    def _text_response(self, text: str):
        return httpx.Response(
            200,
            request=httpx.Request("POST", self.text_url),
            json={"candidates": [{"content": {"parts": [{"text": text}]}}]},
        )

    @contextmanager
    def _sse_stream(self, payload: dict):
        event = {"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]}
        response = httpx.Response(
            200,
            request=httpx.Request("POST", self.video_url),
            content=f"data: {json.dumps(event)}\n\n",
            headers={"Content-Type": "text/event-stream"},
        )
        try:
            yield response
        finally:
            response.close()

    def test_system_instruction_for_all_tasks_has_core_and_no_em_dashes(self):
        for task in ("moments", "captions", "post_copy", "chat", "review", "unknown"):
            with self.subTest(task=task):
                text = editorial_dna.system_instruction_for(task)
                self.assertTrue(text.strip())
                self.assertIn("Encore's core AI video editor", text)
                self.assertIn("Editing Decision Hierarchy", text)
                self.assertIn("Meaning and story", text)
                self.assertIn("Avoid AI slop", text)
                self.assertNotIn("\u2014", text)

    def test_v1_1_confirmed_preferences_in_editorial_dna(self):
        moments = editorial_dna.MOMENT_SELECTION_DNA.lower()
        self.assertIn("very aggressively", moments)
        self.assertIn("variable pacing", moments)
        self.assertIn("3-way", moments)
        self.assertIn("strongest message or insight", moments)
        self.assertIn("most entertaining or emotionally interesting", moments)
        self.assertIn("strongest narrative", moments)

        subs = editorial_dna.CAPTION_STYLE_DNA.lower()
        self.assertIn("minimal editorial", subs)
        self.assertIn("mostly white", subs)
        self.assertIn("separate from social post captions", subs)

        social = editorial_dna.POST_COPY_DNA.lower()
        self.assertIn("social media manager", social)
        self.assertIn("identify the creator's niche", social)
        self.assertIn("destination platform", social)
        self.assertIn("search-friendly", social)
        self.assertIn("use trends selectively", social)
        self.assertIn("international discoverability", social)
        self.assertIn("preserve the creator's voice", social)
        self.assertIn("never invent statistics", social)
        self.assertIn("never reuse the same caption and hashtag set", social)

    def test_build_post_copy_loads_transcript_and_context(self):
        moment = {
            "id": "mom_1",
            "videoId": "vid_1",
            "start": 2.0,
            "end": 18.0,
            "label": "Music tempo shift",
            "reason": "Mood reinterpretation",
        }
        transcript = [
            {"start": 0.0, "end": 1.0, "text": "Outside clip."},
            {"start": 4.0, "end": 9.0, "text": "Slowing the dance shots changed the whole vibe."},
        ]
        fake_copy = {
            "title": "Why slowing footage changes the mood",
            "caption": "Slowing down dance footage to match a nostalgic track.",
            "hashtags": ["#videoediting", "#filmmaking", "#shorts"],
            "tags": ["video editing", "pacing", "shorts"],
        }
        with (
            patch.object(captions.storage, "get_transcript", return_value=transcript) as get_tx,
            patch.object(captions.storage, "get_youtube_connection", return_value={"channelTitle": "Davre Filmworks"}),
            patch.object(captions.storage, "get_video", return_value={"name": "thanksgiving-recap.mp4"}),
            patch.object(captions.storage, "list_clips", return_value=[{"title": "Earlier cut", "hashtags": ["#recap", "#film"]}]),
            patch.object(captions.minds, "get_persistent_memories", return_value=[{"category": "tenet", "content": "Keep titles grounded."}]),
            patch.object(captions.gemini, "available", return_value=True),
            patch.object(captions.gemini, "propose_post_copy", return_value=fake_copy) as prop,
        ):
            result = captions.build_post_copy(moment, user_id="usr_1")

        self.assertEqual(result, fake_copy)
        get_tx.assert_called_once_with("vid_1")
        args, kwargs = prop.call_args
        self.assertIn("Slowing the dance shots changed the whole vibe.", args[1])
        self.assertIn("Davre Filmworks", kwargs["creator_hint"])
        self.assertIn("thanksgiving-recap.mp4", kwargs["creator_hint"])
        self.assertIn("Keep titles grounded.", kwargs["creator_hint"])
        self.assertIn("#recap #film", kwargs["creator_hint"])

    def test_build_post_copy_fallback_is_neutral_and_uses_niche(self):
        with (
            patch.object(captions.gemini, "available", return_value=False),
            patch.object(captions.minds, "available", return_value=False),
            patch.object(captions, "_load_user_niche", return_value="Motion Design"),
        ):
            result = captions.build_post_copy({"label": "Kinetic title breakdown", "start": 0, "end": 12}, user_id="usr_1")
        self.assertIn("#motiondesign", result["hashtags"])
        self.assertNotIn("#studyvlog", result["hashtags"])
        self.assertNotIn("#encore", result["hashtags"])

    def test_propose_video_moments_sends_system_instruction(self):
        moments = {
            "moments": [{"start": 1, "end": 12, "label": "Key turn", "reason": "Payoff", "score": 90}]
        }
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.ffmpeg, "analysis_proxy", return_value="source.mp4"),
            patch.object(gemini, "_upload_video_file", return_value=self.file_record),
            patch.object(gemini, "_wait_file_active", return_value=self.file_record),
            patch.object(gemini.httpx, "stream", side_effect=lambda *a, **kw: self._sse_stream(moments)) as stream,
        ):
            result = gemini.propose_video_moments("source.mp4", [], 30)
        self.assertTrue(result)
        sys_inst = stream.call_args.kwargs["json"]["system_instruction"]["parts"][0]["text"]
        self.assertEqual(sys_inst, editorial_dna.system_instruction_for("moments"))

    def test_propose_moments_sends_system_instruction(self):
        moments = {
            "moments": [{"start": 0, "end": 10, "label": "Clear insight", "reason": "Strong line", "score": 88}]
        }
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", return_value=self._json_response(moments)) as post,
        ):
            result = gemini.propose_moments([{"start": 0, "end": 10, "text": "Here is why it worked."}], 30)
        self.assertTrue(result)
        sys_inst = post.call_args.kwargs["json"]["system_instruction"]["parts"][0]["text"]
        self.assertEqual(sys_inst, editorial_dna.system_instruction_for("moments"))

    def test_propose_post_copy_sends_system_instruction(self):
        copy = {
            "title": "Why slowing down saved the cut",
            "caption": "Music tempo changed the whole mood of this recap.",
            "hashtags": ["#editing", "#filmmaking"],
            "tags": ["editing", "filmmaking"],
        }
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", return_value=self._json_response(copy)) as post,
        ):
            result = gemini.propose_post_copy({"label": "Music shift", "start": 2, "end": 18, "reason": "Mood shift"})
        self.assertTrue(result)
        sys_inst = post.call_args.kwargs["json"]["system_instruction"]["parts"][0]["text"]
        self.assertEqual(sys_inst, editorial_dna.system_instruction_for("post_copy"))

    def test_propose_caption_segments_sends_system_instruction(self):
        segments = {"segments": [{"start": 0.0, "end": 2.0, "text": "Keep the frame honest."}]}
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", return_value=self._json_response(segments)) as post,
        ):
            result = gemini.propose_caption_segments(
                title="Test", caption="Keep the frame honest.", start=0.0, end=5.0, language="en"
            )
        self.assertTrue(result)
        sys_inst = post.call_args.kwargs["json"]["system_instruction"]["parts"][0]["text"]
        self.assertEqual(sys_inst, editorial_dna.system_instruction_for("captions"))

    def test_chat_reply_sends_system_instruction(self):
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", return_value=self._text_response("Trim the greeting first.")) as post,
        ):
            reply = gemini.chat_reply(text="How should I open this?")
        self.assertEqual(reply, "Trim the greeting first.")
        sys_inst = post.call_args.kwargs["json"]["system_instruction"]["parts"][0]["text"]
        self.assertEqual(sys_inst, editorial_dna.system_instruction_for("chat"))

    def test_diagnose_flop_sends_system_instruction(self):
        review = {
            "reasons": ["The opening took too long to show the point."],
            "suggestions": ["Start on the main statement."],
            "aiImprovements": [],
        }
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", return_value=self._json_response(review)) as post,
        ):
            result = gemini.diagnose_flop(src_path=None, views=10, median=100, verdict="flop")
        self.assertTrue(result)
        sys_inst = post.call_args.kwargs["json"]["system_instruction"]["parts"][0]["text"]
        self.assertEqual(sys_inst, editorial_dna.system_instruction_for("review"))


if __name__ == "__main__":
    unittest.main()
