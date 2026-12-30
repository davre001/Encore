"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { ArrowLeft, Pencil, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import EditorProjectDialog from "@/components/editor/EditorProjectDialog";
import { useEditorBack } from "@/components/editor/useEditorBack";
import { clearEditorDraft, readEditorDraft, saveEditorDraft, type EditorDraft } from "@/lib/editorDraft";
import { loadProjects, saveProjects } from "@/lib/mockProjects";
import EditorActions, {
  type ExportTarget,
} from "@/components/editor/EditorActions";
import { TaskProgressTracker } from "@/components/ui/task-progress";
import { ProjectLoadingOverlay } from "@/components/ui/project-loading-overlay";
import Timeline from "@/components/editor/Timeline";
import ToolPanel from "@/components/editor/ToolPanel";
import ToolRail, { type ToolId } from "@/components/editor/ToolRail";
import TransportBar, {
  type AiPermissionMode,
  type TransportEdit,
} from "@/components/editor/TransportBar";
import ClipContextMenu, {
  type ClipMenuAction,
} from "@/components/editor/ClipContextMenu";
import type {
  AnalysisStatus,
  CaptionJob,
  CaptionLanguage,
  CaptionTrack,
  Clip,
  Message,
  Moment,
  PostCheck,
  ProjectProgress,
  ProjectState,
  TakeSegment,
  Video,
} from "@/types";
import { analysisStageLabel } from "@/lib/studioAssets";
import * as api from "@/api/client";
import { extractFrames, extractPeaks, type Frame } from "@/lib/mediaGraphics";
import { formatTime } from "@/lib/timecode";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Local id source — generates fresh, collision-free ids.
let idSeq = 0;
function uid(prefix: string) {
  idSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${idSeq}`;
}

function mindMessage(text: string): Message {
  return { id: uid("msg"), role: "mind", text, createdAt: Date.now() };
}

function youMessage(text: string): Message {
  return { id: uid("msg"), role: "you", text, createdAt: Date.now() };
}

/** Fallback for editor controls before a project exists. Sending a chat creates
 * the project first, so its conversation can be restored after a refresh. */
const PRE_PROJECT_THREAD = "notebook";
const STOPPED_ACTION_PREFIX = "encore.stoppedAction.";

function stoppedActionKey(id: string | null | undefined) {
  return `${STOPPED_ACTION_PREFIX}${id || PRE_PROJECT_THREAD}`;
}

const UNPROMPTED_MIND_LINES = new Set([
  "I am preparing the video, reading the audio, and looking for beats that stand alone.",
  "Regenerating moments from the video.",
  "This browser cannot list installed fonts. Showing web-safe fonts.",
  "Font permission was not granted, so Encore kept the default font list.",
  "Put the playhead inside the clip to split it.",
  "Move the playhead inside the main take to split it.",
  "Move the playhead further into the take before trimming the left side.",
  "Move the playhead earlier in the take before trimming the right side.",
  "Move the playhead further into the selected take segment before trimming left.",
  "Move the playhead earlier in the selected take segment before trimming right.",
  "Not enough tape left here to cut a clip.",
  "Drag the highlighted edges of the take on the timeline to trim its in and out points.",
  "That cut is live. Recut it to change the hook.",
]);

/** Lines the editor used to write on its own, with nobody having typed in Mind.
 *
 * A Keep/Skip, a trim that couldn't run, a font-list failure — the panel or the
 * control already shows the outcome, and these were filed into the thread
 * anyway, then reloaded with the project. The posted-link reply is not in here:
 * that one is the notice the creator asked to keep. */
function isUnpromptedChatLine(message: Message): boolean {
  const text = message.text.trim();
  if (message.role === "you") {
    if (text === "Stopped current editor action.") return true;
    return /^Export ".+" to device$/.test(text) || /^Share “.+” to YouTube$/.test(text);
  }
  if (message.role !== "mind") return false;
  if (text.startsWith("Nothing was left mid-flight")) return true;
  if (UNPROMPTED_MIND_LINES.has(text)) return true;
  return (
    /^Kept “.+”\. Cut created in Cuts\.$/.test(text) ||
    /^Skipped “.+”\.$/.test(text) ||
    /^Failed to (accept|reject) moment:/.test(text) ||
    /^Upload failed:/.test(text) ||
    /^Couldn't remove /.test(text) ||
    /^“.+” is already live\. Recut it to ship a new open\.$/.test(text)
  );
}

/** Union of a server thread and the messages already on screen, oldest first.
 *
 * Only ever used when the server's copy is the *same* thread that is already
 * open; the loader replaces outright when the project changes. Within one
 * thread a bare replace still loses things: the "Posted … watch it here: <url>"
 * line is pushed the moment YouTube answers, and a reload that replaced the list
 * would wipe the only copy of the link off the screen. `ensureProject` is what
 * makes merging the right answer here — it guarantees that line was written
 * under the very thread the loader goes on to read.
 *
 * The server is authoritative, so its rows are kept verbatim — including a
 * genuine repeat of the same text. A local message is only dropped when the
 * server already holds that same role+text, which is the expected case for a
 * message that was pushed optimistically and has since been persisted. Matching
 * on the timestamp as well would not work: the server stamps its own
 * `int(time.time() * 1000)`, so the two copies never agree on a value.
 * Unprompted editor lines are dropped from both sides, so a "Kept …" that was
 * already saved does not come back when the project reopens.
 */
function mergeHistory(local: Message[], server: Message[]): Message[] {
  const kept = server.filter((message) => !isUnpromptedChatLine(message));
  const onServer = new Set(kept.map((message) => `${message.role}|${message.text}`));
  const out = [...kept];
  for (const message of local) {
    if (isUnpromptedChatLine(message)) continue;
    if (onServer.has(`${message.role}|${message.text}`)) continue;
    out.push(message);
  }
  return out.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

/** A safe download filename off a cut title. */
function fileSlug(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "encore-cut"
  );
}

const ASPECTS: { id: string; label: string; ratio: string; n: number }[] = [
  { id: "16:9", label: "16:9", ratio: "16 / 9", n: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: "9 / 16", n: 9 / 16 },
  { id: "4:3", label: "4:3", ratio: "4 / 3", n: 4 / 3 },
  { id: "1:1", label: "1:1", ratio: "1 / 1", n: 1 },
  { id: "4:5", label: "4:5", ratio: "4 / 5", n: 4 / 5 },
  { id: "21:9", label: "21:9", ratio: "21 / 9", n: 21 / 9 },
];

const CAPTION_LANGUAGE_LABELS: Record<CaptionLanguage, string> = {
  en: "English",
  fr: "French",
  es: "Spanish",
  pt: "Portuguese",
  de: "German",
  it: "Italian",
  ar: "Arabic",
  hi: "Hindi",
};

function stem(name: string) {
  return name.replace(/\.[^/.]+$/, "") || name;
}

function persistableMediaUrl(videoId: string | null | undefined, mediaUrl: string | null) {
  if (videoId) return `/api/videos/${encodeURIComponent(videoId)}/file`;
  if (mediaUrl && !mediaUrl.startsWith("blob:")) {
    try {
      const parsed = new URL(mediaUrl, typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1");
      parsed.searchParams.delete("access_token");
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return mediaUrl;
    }
  }
  return null;
}

function initialProjectName() {
  if (typeof window === "undefined") return "Untitled";
  return new URLSearchParams(window.location.search).get("project")
    ? "Opening…"
    : "Untitled";
}

function captionWords(text: string): string[] {
  return text
    .replace(/#[\w-]+/g, "")
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function buildCaptionSegments(
  clip: Clip,
  language: CaptionLanguage,
): CaptionTrack["segments"] {
  const words = captionWords(clip.caption || clip.title || "Caption");
  const chunkSize = 4;
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += chunkSize) {
    chunks.push(words.slice(i, i + chunkSize).join(" "));
  }
  const lines = chunks.length > 0 ? chunks : [clip.title || "Caption"];
  const span = Math.max(clip.end - clip.start, 0.5);
  const step = span / lines.length;
  return lines.map((text, index) => {
    const start = clip.start + step * index;
    const end = index === lines.length - 1 ? clip.end : clip.start + step * (index + 1);
    const line = language === "en" ? text : `[${CAPTION_LANGUAGE_LABELS[language]}] ${text}`;
    // Nothing was heard here, so the words are spread evenly across the cue.
    // They still get times because the preview lights the word being said: a
    // cue without them would render as one flat line while every cue around it
    // beats. The panel reports the track as estimated so no one is told these
    // times came from the audio.
    const pieces = line.split(" ").filter(Boolean);
    const wordStep = (end - start) / Math.max(pieces.length, 1);
    return {
      id: uid("capseg"),
      start,
      end,
      text: line,
      words: pieces.map((piece, position) => ({
        start: start + wordStep * position,
        end: start + wordStep * (position + 1),
        text: piece,
      })),
    };
  });
}

function isMomentRegenerationPrompt(text: string) {
  const lower = text.toLowerCase();
  if (lower.trim() === "/redo") return true;
  return (
    /\b(retry|rerun|re-run|regenerate|redo|refresh)\b/.test(lower) &&
    /\b(moment|moments|beat|beats|cut|cuts)\b/.test(lower)
  );
}

function parsePermissionCommand(text: string): "auto" | "ask" | "help" | null {
  const lower = text.trim().toLowerCase();
  if (!lower.startsWith("/permissions")) return null;
  if (/\b(auto|auto-approve|approve)\b/.test(lower)) return "auto";
  if (/\b(manual|ask|permission)\b/.test(lower)) return "ask";
  return "help";
}

function parseTimeInput(value: string): number | null {
  const clean = value.trim();
  if (!clean) return null;
  if (!clean.includes(":")) {
    const seconds = Number(clean);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }
  const parts = clean.split(":").map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function parseCutCommand(text: string): { start: number; end: number } | null {
  const lower = text.trim().toLowerCase();
  const asksForCut = lower.startsWith("/cut") || /\b(create|make|add)\b.*\bcut\b/.test(lower);
  if (!asksForCut) return null;
  const range = lower.match(/(?:from\s+)?(\d+(?::\d+){0,2}(?:\.\d+)?)\s*(?:-|to|until|through)\s*(\d+(?::\d+){0,2}(?:\.\d+)?)/);
  if (!range) return null;
  const start = parseTimeInput(range[1]);
  const end = parseTimeInput(range[2]);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}

function isPublishPrompt(text: string) {
  const lower = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  if (lower === "/publish" || lower === "/post") return true;
  if (/^(please\s+)?(post|publish|upload|share)( it| this| that)?$/.test(lower)) return true;
  // "publish my cut" never used to match, because the old check demanded the
  // word YouTube. Naming a cut, a clip, or YouTube is enough.
  return (
    /\b(post|publish|upload|share)\b/.test(lower) &&
    /\b(youtube|short|shorts|cut|clip)\b/.test(lower)
  );
}

/** The creator asked to find or rank beats, not only to post a cut they already have. */
function asksToBuildBeforePosting(text: string) {
  const lower = text.trim().toLowerCase();
  return (
    /\b(best|strongest)\b/.test(lower) ||
    /\b(create|make|find|detect|accept|keep|load)\b.*\b(moment|moments|beat|beats)\b/.test(lower)
  );
}

function isYes(text: string) {
  return /^(yes|yeah|yep|yup|do it|go ahead|ok|okay|sure|confirm)\b/i.test(text.trim());
}

function isNo(text: string) {
  return /^(no|nope|don't|dont|cancel|stop)\b/i.test(text.trim());
}

function isDonePrompt(text: string) {
  const lower = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  return /^(done|selected|i selected it|ive selected it|i've selected it|picked it|i picked it|ok|okay|ready)$/.test(lower);
}

function isPleaseFollowup(text: string) {
  const lower = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  return /^(pls|plz|please|please do|do it please|post it please|publish it please)$/.test(lower);
}

function isCreateMomentsPrompt(text: string) {
  const lower = text.trim().toLowerCase();
  return (
    lower === "/moments" ||
    lower === "/cuts" ||
    /\b(moment|moments|beat|beats)\b.*\b(hit|hits|strong|strongest|best|viral|hook|hooks|highlight|highlights)\b/.test(lower) ||
    /\b(hit|hits|strong|strongest|best|viral|hook|hooks|highlight|highlights)\b.*\b(moment|moments|beat|beats)\b/.test(lower) ||
    /\b(find|scan|detect|analy[sz]e|pull|pick)\b.*\b(moment|moments|beat|beats|hook|hooks|highlight|highlights)\b/.test(lower) ||
    /\b(load|create|make|add|accept|keep|turn)\b.*\b(moment|moments|beat|beats)\b.*\b(timeline|cut|cuts|clip|clips)?\b/.test(lower) ||
    /\b(create|make|add)\b.*\b(best|strongest)\b.*\b(cut|cuts|clip|clips|moment|moments)\b/.test(lower)
  );
}

function isStartWorkPrompt(text: string) {
  const lower = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  return (
    lower === "start" ||
    lower === "yes start" ||
    lower === "start now" ||
    /^(yes|yeah|yep|yup|ok|okay|sure|go ahead|do it)\s+(start|begin|scan|analyze|analyse|find|detect)\b/.test(lower) ||
    /^(start|begin|scan|analyze|analyse|find|detect)\b.*\b(video|take|moments|beats|hooks|highlights)?\b/.test(lower)
  );
}

function isCaptionPrompt(text: string) {
  const lower = text.trim().toLowerCase();
  return lower === "/captions" || /\b(add|create|generate|make)\b.*\b(caption|captions|subtitles|cc)\b/.test(lower);
}

/** Whether a chat message actually names subtitles.
 *
 * The verb-free check matters for post requests: "post it to YouTube" and "post
 * it with captions" both route to the same action, and only the second one wants
 * a caption layer. Matching the noun alone is what tells them apart.
 */
function asksForCaptions(text: string) {
  return /\b(caption|captions|subtitles|cc)\b/i.test(text);
}

function wantsFullAutoPost(text: string) {
  const lower = text.trim().toLowerCase();
  return (
    isPublishPrompt(text) ||
    /\b(create|make|cut|load|accept|keep)\b.*\b(moment|moments|cut|cuts|clip|clips)\b.*\b(post|publish|upload|share)\b/.test(lower) ||
    /\b(post|publish|upload|share)\b.*\b(best|strongest)\b.*\b(moment|cut|clip)\b/.test(lower)
  );
}

/** Whether a chat message is asking to pick interrupted work back up.
 *
 * This has to be caught before the generic chat fallback. "Continue" used to be
 * handed straight to the Mind, which had no way to act on it: it read the
 * context, answered "Processing the remaining 3 moments", and no code ran at
 * all. Resuming is a control command like /permissions, so the editor handles it
 * itself rather than asking a language model to describe work it cannot start.
 *
 * Anchored to the start of the message so a passing "continue" mid-sentence
 * ("then continue cutting from 12s") still reaches the ordinary routing.
 */
function isResumePrompt(text: string) {
  const lower = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  return (
    lower === "/resume" ||
    lower === "/continue" ||
    /^(resume|continue|carry on|keep going|go on|pick up)\b/.test(lower) ||
    /^where (were we|did we|are we)\b/.test(lower)
  );
}

function timedOutAnalysisStatus(videoId: string): AnalysisStatus {
  return {
    videoId,
    stage: "error",
    message:
      "Timeout error",
    errorType: "timeout",
    updatedAt: Date.now(),
    done: true,
  };
}

function completedAnalysisStatus(videoId: string, count: number): AnalysisStatus {
  return {
    videoId,
    stage: "complete",
    message: `Found ${count} standout moment${count === 1 ? "" : "s"}.`,
    updatedAt: Date.now(),
    done: true,
  };
}

/**
 * Read a file's real duration and pixel size off a throwaway <video>, so the
 * timeline can lay the take out at true time and the frame can open at the
 * take's own shape instead of assuming 16:9. Resolves zeros (→ the caller falls
 * back to a stored guess) when the file has no readable metadata, and never
 * hangs — a 6s guard resolves.
 */
function probeMedia(url: string): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const empty = { duration: 0, width: 0, height: 0 };
    if (typeof document === "undefined") {
      resolve(empty);
      return;
    }
    const video = document.createElement("video");
    let done = false;
    const finish = (value: { duration: number; width: number; height: number }) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      resolve({
        duration: Number.isFinite(value.duration) && value.duration > 0 ? value.duration : 0,
        width: value.width > 0 ? value.width : 0,
        height: value.height > 0 ? value.height : 0,
      });
    };
    const timer = window.setTimeout(() => finish(empty), 6000);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () =>
      finish({
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
      });
    video.onerror = () => finish(empty);
    video.src = url;
  });
}

/**
 * The preset whose shape is closest to the imported video's own.
 *
 * Snapping rather than inventing a seventh ratio keeps every frame the menu
 * can show, and every path that renders or exports one, unchanged. Compared in
 * ratio space, not pixels, so 1080×1920 and 2160×3840 both land on 9:16.
 */
function nearestAspect(width: number, height: number): string | null {
  if (!width || !height) return null;
  const ratio = width / height;
  let best = ASPECTS[0];
  for (const item of ASPECTS) {
    if (Math.abs(Math.log(item.n / ratio)) < Math.abs(Math.log(best.n / ratio))) {
      best = item;
    }
  }
  return best.id;
}

/** How long a caption run may take before the editor stops waiting on it.
 *
 * Reading a long take through whisper is genuinely slow, but a bar that never
 * resolves is worse than one that gives up and falls back to the estimate.
 */
const CAPTION_JOB_TIMEOUT_MS = 240_000;
const CAPTION_JOB_POLL_MS = 700;

/**
 * Follow a caption job until it finishes, reporting each stage it publishes.
 *
 * Returns the finished track, or null when the run errored or timed out.
 * `stopped` is reported separately because the two are not the same thing: a
 * cancelled run must leave the panel exactly as it was, while a failed one
 * falls back to the local estimate.
 */
async function pollCaptionJob(
  clipId: string,
  onProgress: (job: CaptionJob) => void,
  isStopped: () => boolean,
): Promise<{ track: CaptionTrack | null; stopped: boolean }> {
  const deadline = Date.now() + CAPTION_JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, CAPTION_JOB_POLL_MS));
    if (isStopped()) return { track: null, stopped: true };
    try {
      const job = await api.getCaptionJob(clipId);
      onProgress(job);
      if (job.done) return { track: job.track ?? null, stopped: false };
    } catch {
      // A dropped poll says nothing about the job itself — the backend is
      // still reading the take. Keep following it.
    }
  }
  return { track: null, stopped: false };
}


type MenuState = {
  kind: "clip" | "take";
  clipId: string | null;
  x: number;
  y: number;
};

export default function Editor() {
  const router = useRouter();
  const { user } = useAuth();
  const [video, setVideo] = useState<Video | null>(null);
  const [busy, setBusy] = useState(false);
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus | null>(null);
  const [moments, setMoments] = useState<Moment[]>([]);
  const [clips, setClips] = useState<Clip[]>([]);
  // Ids the backend knows about (from decide→listClips, or created at publish).
  // Anything not in here is a local-only cut that must be created before it can
  // be posted; anything in here gets its edits PATCHed at publish time.
  const serverClipIds = useRef<Set<string>>(new Set<string>());
  const [checks, setChecks] = useState<PostCheck[]>([]);
  // Starts empty. The thread answers what the creator asked, so an opening line
  // nobody prompted is the first thing that rule has to silence.
  const [messages, setMessages] = useState<Message[]>([]);

  const [tool, setTool] = useState<ToolId>("take");
  const [panelOpen, setPanelOpen] = useState(true);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [regeneratingMoments, setRegeneratingMoments] = useState(false);
  // Progress for work the backend cannot report (cutting, captioning,
  // publishing). Analysis phases come from analysisStatus instead, and every
  // action clears this in a finally so a finished bar never lingers on screen.
  const [actionProgress, setActionProgress] = useState<{ label: string; percent: number } | null>(null);
  const [resumedProject, setResumedProject] = useState(false);
  const taskFailureRef = useRef<string | null>(null);
  const [actionStopped, setActionStopped] = useState(false);
  const stoppedActionRef = useRef(false);
  const [startMinimizedOnRestore, setStartMinimizedOnRestore] = useState(false);
  const [remoteProgress, setRemoteProgress] = useState<ProjectProgress | null>(null);
  const localDriverRef = useRef(false);
  const lastProgressSyncRef = useRef<{ sig: string; at: number }>({ sig: "", at: 0 });
  const remoteWasActiveRef = useRef(false);
  const lastSyncedUpdatedAtRef = useRef(0);
  const lastContentSyncAtRef = useRef(0);
  const rejoinAnalysisRef = useRef<string | null>(null);
  const autoResumeRef = useRef<string | null>(null);

  // Clip editing: a one-slot clipboard for copy/cut/paste and a linear
  // undo/redo history over the structural clip operations.
  const [clipboard, setClipboard] = useState<Clip | null>(null);
  const [past, setPast] = useState<Clip[][]>([]);
  const [future, setFuture] = useState<Clip[][]>([]);
  const [takePast, setTakePast] = useState<TakeSegment[][]>([]);
  const [takeFuture, setTakeFuture] = useState<TakeSegment[][]>([]);
  const [menu, setMenu] = useState<MenuState | null>(null);

  // Take-level edit state: multiple take segments (from splitting the main clip),
  // trimmed in/out, plus a pulse that flags trim handles.
  const [takeSegments, setTakeSegments] = useState<TakeSegment[]>([]);
  const [selectedTakeId, setSelectedTakeId] = useState<string | null>(null);
  const [takeIn, setTakeIn] = useState(0);
  const [takeOut, setTakeOut] = useState(0);
  const [trimPulse, setTrimPulse] = useState(false);
  const [captionTracks, setCaptionTracks] = useState<CaptionTrack[]>([]);
  const [selectedCaptionTrackId, setSelectedCaptionTrackId] = useState<string | null>(null);
  // What Delete acts on. A take, a cut, and a text layer can all be "selected"
  // at once, and the last one the user clicked is the only one Delete removes.
  const [selection, setSelection] = useState<"take" | "clip" | "caption" | null>(null);
  const [fontChoices, setFontChoices] = useState<string[]>([
    "Inter",
    "Arial",
    "Georgia",
    "Impact",
    "Montserrat",
    "Poppins",
    "Roboto",
  ]);

  // View toggles that live on the transport bar.
  const [aiOn, setAiOn] = useState(false);
  const [aiPermissionMode, setAiPermissionMode] =
    useState<AiPermissionMode>("ask");
  const [compareOn, setCompareOn] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [previewRotate, setPreviewRotate] = useState(0);
  const [previewFlip, setPreviewFlip] = useState(false);

  // Playback: a real object URL off the picked file, so the monitor actually
  // plays the take and the playhead tracks real time.
  const mediaRef = useRef<HTMLVideoElement>(null);
  const mediaRecoveryRef = useRef<string | null>(null);
  const mediaRecoveryAttemptsRef = useRef({ url: "", count: 0 });
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);

  // Real filmstrip + waveform pulled off the uploaded blob for the timeline.
  const [frames, setFrames] = useState<Frame[]>([]);
  const [peaks, setPeaks] = useState<number[] | null>(null);

  const [exporting, setExporting] = useState<ExportTarget | null>(null);
  const [projectName, setProjectName] = useState(initialProjectName);
  const [renaming, setRenaming] = useState(false);
  const [aspect, setAspect] = useState("16:9");
  const [pxPerSecond, setPxPerSecond] = useState(12);
  const [timelineH, setTimelineH] = useState(12);

  const stageRef = useRef<HTMLElement>(null);
  const monitorRef = useRef<HTMLDivElement>(null);
  const [monitorEl, setMonitorEl] = useState<HTMLDivElement | null>(null);
  const stageFileRef = useRef<HTMLInputElement>(null);
  const [stageDrag, setStageDrag] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  // Project persistence and auto-save
  const [projectId, setProjectId] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const isInitialLoad = useRef(true);
  // Bumped when a load is abandoned (the creator imported a video before the
  // saved project arrived). A late response must not paint over that new take.
  const projectLoadToken = useRef(0);
  const projectIdRef = useRef<string | null>(null);
  const projectCreation = useRef<Promise<string | null> | null>(null);
  const [projectToOpen, setProjectToOpen] = useState<string | null>(null);
  const [projectLoading, setProjectLoading] = useState(false);
  const loadedProject = useRef<ProjectState | null>(null);
  const prefetchedProject = useRef<ProjectState | null>(null);
  const [projectDialog, setProjectDialog] = useState<"leave" | "resume" | null>(null);
  const [savedDraft, setSavedDraft] = useState<EditorDraft | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const autoSaveInFlight = useRef<Promise<void> | null>(null);
  const resumePlayhead = useRef<number | null>(null);
  // Set when the frame's ratio is a human's or a saved project's choice. An
  // import detects the take's own shape only while this is still false, so
  // "unless the user chooses to change it" holds across a reload too.
  const aspectChosen = useRef(false);
  // Pixel size read off the imported file, for the Take panel's note.
  const [importedShape, setImportedShape] = useState<{ width: number; height: number } | null>(null);
  // Which project the messages on screen came from, so the loader can tell a
  // reload of the current thread (merge) from a move to another one (replace).
  const openThread = useRef<string | null>(null);
  // Manual mode asked before running the auto-approve pipeline. The next reply
  // is yes or no to that question, not a new instruction.
  const pendingManualConfirm = useRef<string | null>(null);
  const pendingSelectedPublish = useRef<string | null>(null);
  const publishingClipIds = useRef<Set<string>>(new Set());
  const autoApproveRunningRef = useRef(false);
  const activePublishRef = useRef<{ localId: string; serverId: string } | null>(null);
  const sourceUnavailableRef = useRef(false);
  const publishedClipIds = useRef<Set<string>>(new Set());
  const publishedMessageKeys = useRef<Set<string>>(new Set());

  /** The chat thread this session talks into: the project, and only the project.
   *
   * Keying the thread by anything else is what let projects mix. It used to be
   * `video?.id || projectId || "notebook"`, so a project that had a take wrote
   * under the video while one that did not wrote under the project, a re-cut
   * kept writing into the thread of the project it was cut from, and the loader
   * merged whatever came back into whatever was already on screen. One project,
   * one thread — and a project that has just been created reads an empty one.
   */
  const threadId = projectId ?? PRE_PROJECT_THREAD;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stopped = window.localStorage.getItem(stoppedActionKey(projectId)) === "1";
    stoppedActionRef.current = stopped;
    setActionStopped(stopped);
  }, [projectId]);
  // Posted/verdict state persisted onto the project so History can tell a draft
  // apart from a posted hit / mid / flop and resume the right one.
  const [projectStatus, setProjectStatus] =
    useState<"draft" | "posted" | "checked">("draft");
  const [projectVerdict, setProjectVerdict] =
    useState<"hit" | "mid" | "flop" | null>(null);
  const [projectViews, setProjectViews] = useState<number | null>(null);
  const [projectPostUrl, setProjectPostUrl] = useState<string | null>(null);
  const [projectPostId, setProjectPostId] = useState<string | null>(null);

  useEditorBack(requestLeaveProject);

  // An explicit project link opens directly; a general Editor visit offers
  // the draft last saved by this account before opening an empty canvas.
  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    const qProject = params.get("project");
    if (qProject) {
      const navEntry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (navEntry?.type === "reload") {
        setStartMinimizedOnRestore(true);
      }
      setProjectLoading(true);
      setProjectToOpen(qProject);
      return;
    }
    const draft = readEditorDraft(user.id);
    if (draft) {
      setSavedDraft(draft);
      setProjectDialog("resume");
    } else {
      isInitialLoad.current = false;
    }
  }, [user?.id]);

  // Load the requested project, including the saved media and editing state.
  useEffect(() => {
    const qProject = projectToOpen;
    if (!qProject) {
      return;
    }
    setResumedProject(true);
    setProjectLoading(true);
    // Chat can restore from the URL while the video's project state loads.
    projectIdRef.current = qProject;
    setProjectId(qProject);

    let mounted = true;
    const token = ++projectLoadToken.current;
    const cached = prefetchedProject.current;
    prefetchedProject.current = null;
    const opening = cached?.id === qProject ? Promise.resolve(cached) : api.getProject(qProject, { onNotice: setStatusText, shouldStop: () => !mounted });
    opening
      .then(async (proj) => {
        if (!mounted || !proj || token !== projectLoadToken.current) return;
        loadedProject.current = proj;
        lastSyncedUpdatedAtRef.current = proj.updatedAt || 0;
        projectIdRef.current = proj.id;
        setProjectId(proj.id);
        setProjectName(proj.name || "Untitled");
        if (proj.takeIn !== undefined) setTakeIn(proj.takeIn);
        if (proj.takeOut !== undefined) setTakeOut(proj.takeOut);
        if (proj.takeSegments && proj.takeSegments.length > 0) {
          setTakeSegments(proj.takeSegments);
          setSelectedTakeId(proj.takeSegments[0].id);
        }
        if (proj.clips && proj.clips.length > 0) {
          setClips(proj.clips);
          setSelectedClipId(proj.clips[0].id);
        }
        if (proj.effects) {
          if (proj.effects.rotate !== undefined) setPreviewRotate(proj.effects.rotate);
          if (proj.effects.flip !== undefined) setPreviewFlip(proj.effects.flip);
          if (proj.effects.aspect) {
            setAspect(proj.effects.aspect);
            // A stored ratio is someone's decision (or a detection already made
            // for this project) — a later import must not quietly replace it.
            aspectChosen.current = true;
          }
          if (proj.effects.aiOn !== undefined) setAiOn(proj.effects.aiOn);
          if (proj.effects.aiPermissionMode) setAiPermissionMode(proj.effects.aiPermissionMode);
          if (proj.effects.compareOn !== undefined) setCompareOn(proj.effects.compareOn);
          if (proj.effects.captionTracks) {
            setCaptionTracks(proj.effects.captionTracks);
            setSelectedCaptionTrackId(proj.effects.captionTracks[0]?.id ?? null);
          }
        }
        // Restore posted/verdict state so a resumed posted project stays posted.
        if (proj.status) setProjectStatus(proj.status);
        if (proj.verdict) setProjectVerdict(proj.verdict);
        if (proj.views !== undefined && proj.views !== null) setProjectViews(proj.views);
        if (proj.postUrl) setProjectPostUrl(proj.postUrl);
        if (proj.postId) setProjectPostId(proj.postId);
        if (typeof proj.playhead === "number" && proj.playhead > 0) {
          resumePlayhead.current = proj.playhead;
          setTime(proj.playhead);
        }
        if (proj.videoId) {
          // Project rows persist in the database, but Render's local upload
          // directory may be replaced during a deployment. Verify the source
          // record before enabling playback or reconnecting an analysis poll.
          await api
            .getVideo(proj.videoId, { onNotice: setStatusText, shouldStop: () => !mounted })
            .then(async (restoredVideo) => {
              if (!mounted || token !== projectLoadToken.current) return;
              setVideo(restoredVideo);
              setMediaUrl(api.videoFileUrl(proj.videoId!));
              const [foundMoments, foundClips, status] = await Promise.all([
                api.listMoments(proj.videoId!, { onNotice: setStatusText, shouldStop: () => !mounted }).catch(() => []),
                api.listClips(proj.videoId!, { onNotice: setStatusText, shouldStop: () => !mounted }).catch(() => proj.clips ?? []),
                api.getAnalysisStatus(proj.videoId!, { onNotice: setStatusText, shouldStop: () => !mounted }).catch(() => null),
              ]);
              if (!mounted || token !== projectLoadToken.current) return;
              setMoments(foundMoments);
              setClips(foundClips);
              serverClipIds.current = new Set(foundClips.map((clip) => clip.id));
              setSelectedClipId(foundClips[0]?.id ?? null);
              if (status) {
                setAnalysisStatus(
                  foundMoments.length > 0 && !status.done
                    ? completedAnalysisStatus(proj.videoId!, foundMoments.length)
                    : status,
                );
              }
            })
            .catch((error) => {
              if (!mounted || token !== projectLoadToken.current) return;
              sourceUnavailableRef.current = true;
              showStatus(taskFailureRef.current = errorText("Couldn't resume", error));
              setVideo(null);
              setMediaUrl(null);
              setAnalysisStatus(null);
            });
        }
        const savedProgress = await api.getProjectProgress(proj.id).catch(() => null);
        if (!mounted || token !== projectLoadToken.current) return;
        if (savedProgress?.paused) {
          stoppedActionRef.current = true;
          setActionStopped(true);
          setRemoteProgress(savedProgress);
          remoteWasActiveRef.current = false;
        } else if (savedProgress?.active) {
          setRemoteProgress(savedProgress);
          remoteWasActiveRef.current = true;
          setResumedProject(false);
        } else {
          setRemoteProgress(savedProgress);
          remoteWasActiveRef.current = false;
        }
        setSaveStatus("saved");
      })
      .catch((err) => {
        if (!mounted || token !== projectLoadToken.current) return;
        console.warn("Could not load project:", err);
        setProjectName("Untitled");
        showStatus(errorText("Couldn't open project", err));
      })
      .finally(() => {
        if (mounted && token === projectLoadToken.current) {
          setProjectLoading(false);
          window.setTimeout(() => {
            isInitialLoad.current = false;
          }, 600);
        }
      });

    return () => {
      mounted = false;
    };
  }, [projectToOpen]);

  /** The project row for the state on screen, minus its id.
   *
   * One builder for every writer — auto-save, the first save of a new project,
   * and publishing — because when they disagreed a project could be stored with
   * the wrong clips, or with no video at all.
   *
   * `overrides` is spread last so a caller can swap in what it knows better:
   * publishing passes the clips it has just marked posted, plus the outcome
   * fields that only exist once YouTube has answered.
   */
  function projectPayload(overrides: Partial<ProjectState> = {}) {
    return {
      name: projectName || "Untitled Take",
      videoId: video?.id ?? loadedProject.current?.videoId ?? null,
      mediaUrl: persistableMediaUrl(video?.id ?? loadedProject.current?.videoId, mediaUrl),
      playhead: time,
      status: projectStatus,
      verdict: projectVerdict ?? undefined,
      views: projectViews ?? undefined,
      postUrl: projectPostUrl ?? undefined,
      postId: projectPostId ?? undefined,
      takeIn,
      takeOut,
      takeSegments,
      clips,
      effects: {
        rotate: previewRotate,
        flip: previewFlip,
        aspect,
        aiOn,
        aiPermissionMode,
        compareOn,
        captionTracks,
      },
      ...overrides,
    };
  }

  /** Make sure this session has a project row, and return its id.
   *
   * The chat thread is the project, so a write that lands before the project
   * exists is filed under the pre-project key and disappears from the thread the
   * moment a real id arrives and the loader swaps to it — which is exactly how
   * the "Posted … watch it here" link got lost. Uploading and publishing both
   * call this first, as does the first chat message.
   *
   * `overrides` exists for the upload path, which calls this the instant the
   * server returns a video id that the state above has not rendered yet.
   */
  async function ensureProject(
    overrides: Partial<ProjectState> = {},
  ): Promise<string | null> {
    const existingId = projectIdRef.current;
    if (existingId) {
      // A project created from chat has no video yet. The first upload has to
      // write its name and video onto that row, or the title stays "Untitled"
      // and a later reload shows the old name next to the new take.
      if (Object.keys(overrides).length > 0) {
        await api.updateProject(existingId, overrides).catch(() => null);
      }
      return existingId;
    }
    if (projectCreation.current) {
      const id = await projectCreation.current;
      if (id && Object.keys(overrides).length > 0) {
        await api.updateProject(id, overrides).catch(() => null);
      }
      return id;
    }
    const creating = (async () => {
      try {
        const saved = await api.saveProject(projectPayload(overrides));
        if (!saved?.id) return null;
        projectIdRef.current = saved.id;
        openThread.current = saved.id;
        setProjectId(saved.id);
        if (typeof window !== "undefined") {
          const url = new URL(window.location.href);
          url.searchParams.set("project", saved.id);
          window.history.replaceState({ ...window.history.state }, "", url.toString());
        }
        return saved.id;
      } catch {
        return null;
      }
    })();
    projectCreation.current = creating;
    try {
      return await creating;
    } finally {
      if (projectCreation.current === creating) projectCreation.current = null;
    }
  }

  function goHome() {
    router.replace("/home");
  }

  function requestLeaveProject() {
    if (projectDialog === "resume") {
      goHome();
      return;
    }
    mediaRef.current?.pause();
    setPlaying(false);
    setDraftError(null);
    if (projectToOpen && projectLoading) {
      goHome();
      return;
    }
    const isOpenedExistingProject = Boolean(
      loadedProject.current && loadedProject.current.id === projectIdRef.current,
    );
    if (isOpenedExistingProject) {
      void saveDraftAndLeave();
      return;
    }
    setProjectDialog("leave");
  }

  async function saveDraftAndLeave() {
    if (!user || draftBusy || projectLoading) return;
    setDraftBusy(true);
    setDraftError(null);
    const restored = loadedProject.current?.id === projectIdRef.current ? loadedProject.current : null;
    const videoId = video?.id ?? restored?.videoId ?? null;
    const snapshot = projectPayload({ videoId, mediaUrl: persistableMediaUrl(videoId, mediaUrl) });
    try {
      // Finish earlier auto-saves before writing the final state on screen.
      await autoSaveInFlight.current;
      const id = await ensureProject();
      if (!id) throw new Error("The project could not be saved.");
      const saved = await api.saveProject({ id, ...snapshot });
      saveEditorDraft(user.id, saved.id, saved.name);
      setSaveStatus("saved");
      goHome();
    } catch (error) {
      setDraftError(errorText("Couldn't save draft", error));
      setProjectDialog("leave");
    } finally {
      setDraftBusy(false);
    }
  }

  function quitProject() {
    const quittedId = projectIdRef.current;
    if (user && quittedId) clearEditorDraft(user.id, quittedId);
    // Quitted unposted projects must not stay in History.
    if (quittedId && !projectPostUrl && projectStatus === "draft") {
      projectIdRef.current = null;
      setProjectId(null);
      try {
        saveProjects(loadProjects().filter((project) => project.id !== quittedId));
      } catch {
        /* ignore storage quota errors */
      }
      void api.deleteProject(quittedId).catch(() => {});
    }
    goHome();
  }

  async function continueSavedDraft() {
    if (!savedDraft || draftBusy) return;
    setDraftBusy(true);
    setDraftError(null);
    try {
      const saved = await api.getProject(savedDraft.projectId, { timeoutMs: 30_000 });
      prefetchedProject.current = saved;
      const url = new URL(window.location.href);
      url.searchParams.set("project", saved.id);
      window.history.replaceState({ ...window.history.state }, "", url.toString());
      setProjectLoading(true);
      setProjectDialog(null);
      setProjectToOpen(saved.id);
    } catch (error) {
      const missing = (error as { status?: number }).status === 404;
      if (missing && user) clearEditorDraft(user.id, savedDraft.projectId);
      setDraftError(missing ? "This draft is no longer available. Start a new project." : errorText("Couldn't open draft", error));
    } finally {
      setDraftBusy(false);
    }
  }

  function startNewProject() {
    if (user) clearEditorDraft(user.id);
    setSavedDraft(null);
    setProjectDialog(null);
    setDraftError(null);
    handleReset();
  }

  function persistProjectPatch(overrides: Partial<ProjectState>) {
    void (async () => {
      try {
        if (!(await ensureProject(overrides))) throw new Error("Project could not be saved.");
        setSaveStatus("saved");
      } catch (err) {
        console.warn("Immediate project save failed:", err);
      }
    })();
  }
  // Auto-save project whenever take segments, clips, or effect options change
  useEffect(() => {
    if (isInitialLoad.current || sourceUnavailableRef.current || projectDialog) return;
    // Don't auto-save an empty, untouched canvas or while a local blob upload is still in flight
    if (!video && clips.length === 0 && takeSegments.length === 0 && !mediaUrl) {
      return;
    }
    if (!video && Boolean(mediaUrl?.startsWith("blob:"))) {
      return;
    }

    setSaveStatus("saving");
    const timer = window.setTimeout(async () => {
      const previous = autoSaveInFlight.current;
      const saving = (async () => {
        await previous;
        try {
          const currentId = projectIdRef.current ?? (await ensureProject());
          if (!currentId) throw new Error("Project could not be saved.");
          const res = await api.saveProject({ id: currentId, ...projectPayload() });
          if (res?.updatedAt) {
            lastSyncedUpdatedAtRef.current = Math.max(lastSyncedUpdatedAtRef.current, res.updatedAt);
          }
          if (res && res.id && res.id !== projectId) {
            setProjectId(res.id);
            // Update URL without full reload so refresh preserves the project
            if (typeof window !== "undefined") {
              const url = new URL(window.location.href);
              url.searchParams.set("project", res.id);
              window.history.replaceState({ ...window.history.state }, "", url.toString());
            }
          }
          setSaveStatus("saved");
        } catch (err) {
          console.warn("Auto-save failed:", err);
          setSaveStatus("idle");
        }
      })();
      autoSaveInFlight.current = saving;
      try {
        await saving;
      } finally {
        if (autoSaveInFlight.current === saving) autoSaveInFlight.current = null;
      }
    }, 900);

    return () => window.clearTimeout(timer);
  }, [
    projectId,
    projectName,
    takeIn,
    takeOut,
    takeSegments,
    clips,
    previewRotate,
    previewFlip,
    aspect,
    aiOn,
    aiPermissionMode,
    compareOn,
    captionTracks,
    video,
    mediaUrl,
    projectStatus,
    projectVerdict,
    projectViews,
    projectPostUrl,
    projectPostId,
    projectDialog,
  ]);


  useEffect(() => {
    api
      .getAiSettings()
      .then((settings) => setAiPermissionMode(settings.aiPermissionMode))
      .catch(() => {});
  }, []);

  // Release the blob when it is swapped out or the editor unmounts.
  useEffect(() => {
    if (!mediaUrl || !mediaUrl.startsWith("blob:")) return;
    return () => URL.revokeObjectURL(mediaUrl);
  }, [mediaUrl]);

  // Persist the playhead on pause so Continue restores the last watched spot.
  // Do not key the main auto-save on `time` — that would write on every frame.
  useEffect(() => {
    if (isInitialLoad.current || sourceUnavailableRef.current || playing || !projectId) return;
    const at = time;
    const timer = window.setTimeout(() => {
      void api.updateProject(projectId, { playhead: at }).catch(() => {});
    }, 400);
    return () => window.clearTimeout(timer);
  }, [playing, time, projectId]);

  // Track real fullscreen so the toolbar button reflects the actual state.
  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // Pull a real filmstrip and audio-peak envelope off the uploaded blob once we
  // know its true duration. Gated on a real media clock so the mock/stand-in
  // uploads (which never report a duration) stay silent — no decode, no noise.
  useEffect(() => {
    let cancelled = false;
    setFrames([]);
    setPeaks(null);
    if (!mediaUrl || mediaDuration <= 0) return;
    (async () => {
      const nextFrames = await extractFrames(mediaUrl, mediaDuration, 48);
      if (!cancelled) setFrames(nextFrames);
      const nextPeaks = await extractPeaks(mediaUrl, 600);
      if (!cancelled) setPeaks(nextPeaks);
    })();
    return () => {
      cancelled = true;
    };
  }, [mediaUrl, mediaDuration]);

  function analysisFailure(prefix: string, err: unknown): {
    message: string;
    errorType: NonNullable<AnalysisStatus["errorType"]>;
  } {
    const raw = err instanceof Error ? err.message : String(err || "Unknown error");
    const lower = raw.toLowerCase();
    if (lower.includes("connect a youtube channel")) {
      return { message: "Reconnect your YouTube channel in Settings.", errorType: "api" };
    }
    if (
      lower.includes("video file not found") ||
      lower.includes("video not found") ||
      lower.includes("source video")
    ) {
      return {
        message: "The source video is no longer available. Upload it again.",
        errorType: "unknown",
      };
    }
    if (lower.includes("401") || lower.includes("authentication required") || lower.includes("expired session")) {
      return {
        message: "Your session has expired. Sign in again.",
        errorType: "unknown",
      };
    }
    if (lower.includes("timeout") || lower.includes("timed out")) {
      return { message: `${prefix}: Timeout error`, errorType: "timeout" };
    }
    if (lower.includes("econnrefused") || lower.includes("unable to connect")) {
      return { message: `${prefix}: App server error`, errorType: "api" };
    }
    if (
      lower.includes("failed to fetch") ||
      lower.includes("networkerror") ||
      lower.includes("load failed") ||
      lower.includes("internet disconnected") ||
      lower.includes("getaddrinfo") ||
      lower.includes("connection")
    ) {
      return {
        message: `${prefix}: Connection error, check your network.`,
        errorType: "network",
      };
    }
    if (lower.includes("429") || lower.includes("rate limit") || lower.includes("quota")) {
      return { message: `${prefix}: Rate limit error`, errorType: "quota" };
    }
    if (lower.includes("api error") || lower.includes("500") || lower.includes("503")) {
      return { message: `${prefix}: API error`, errorType: "api" };
    }
    if (lower.includes("video ai") && lower.includes("could not finish")) {
      return { message: `${prefix}: API error`, errorType: "api" };
    }
    return { message: `${prefix}: ${raw}`, errorType: "unknown" };
  }
  function errorText(prefix: string, err: unknown) {
    return analysisFailure(prefix, err).message;
  }
  function showStatus(text: string) {
    setStatusText(text);
  }
  const pushMind = useCallback((text: string, persist = true) => {
    setStatusText(null);
    setMessages((prev) => [...prev, mindMessage(text)]);
    if (!persist) return;
    void api.saveEditorEvent(projectIdRef.current ?? threadId, text).catch(() => {});
  }, [threadId]);

  async function setPermissionMode(mode: AiPermissionMode, announce = false) {
    setAiPermissionMode(mode);
    // Persist every change so the stored mode can never drift away from what the
    // toolbar shows — a stale stored value is what used to flip this back.
    await api.updateAiSettings(mode).catch(() => null);
    if (announce) {
      pushMind(
        mode === "auto"
          ? "Permission mode set to Auto approve.\n\nI will accept the strongest moments and prepare the best cut automatically after analysis."
          : "Permission mode set to Ask every time.\n\nI will wait for you to approve moments and posting actions.",
      );
    }
    if (mode === "auto" && moments.some((moment) => moment.status === "pending") && !busy) {
      void autoApproveMoments(moments);
    }
  }

  /* ---- Take ---- */

  async function handleUpload(file: File) {
    if (file.size > api.MAX_VIDEO_UPLOAD_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      const message = `This video is ${sizeMb} MB. Maximum upload size is ${api.MAX_VIDEO_UPLOAD_MB} MB.`;
      setUploadNotice(message);
      showStatus(message);
      return;
    }
    setUploadNotice(null);
    setStartMinimizedOnRestore(false);
    setResumedProject(false);
    sourceUnavailableRef.current = false;
    const importedName = stem(file.name) || "Untitled";
    // The saved project had not finished opening, so this import is a new
    // project. Applying the late load afterwards is what put the old take on
    // the timeline under the new file's name.
    if (isInitialLoad.current) {
      projectLoadToken.current += 1;
      isInitialLoad.current = false;
      projectIdRef.current = null;
      setProjectId(null);
      if (typeof window !== "undefined") {
        const next = new URL(window.location.href);
        next.searchParams.delete("project");
        window.history.replaceState({ ...window.history.state }, "", next.toString());
      }
    }
    clearStoppedAction();
    taskFailureRef.current = null;
    setBusy(true);
    // Do not let refresh-resume polling follow the previous take while this
    // file is being uploaded. Render may no longer have that local record.
    setVideo(null);
    setAnalysisStatus({
      videoId: "pending",
      stage: "queued",
      message: "Preparing upload.",
      updatedAt: Date.now(),
      done: false,
    });
    setMoments([]);
    setClips([]);
    serverClipIds.current.clear();
    setChecks([]);
    setSelectedClipId(null);
    setMenu(null);
    setClipboard(null);
    setPast([]);
    setFuture([]);
    setTakePast([]);
    setTakeFuture([]);
    setCaptionTracks([]);
    setSelectedCaptionTrackId(null);
    setPreviewRotate(0);
    setPreviewFlip(false);
    setTime(0);
    setPlaying(false);
    setMediaDuration(0);
    setFrames([]);
    setPeaks(null);
    // A new take is a draft. Recutting a posted hit/mid/flop starts a fresh
    // project so the posted History row (and its Re-cut action) stays put.
    if (projectStatus === "posted" || projectStatus === "checked") {
      setProjectId(null);
      if (typeof window !== "undefined") {
        const next = new URL(window.location.href);
        next.searchParams.delete("project");
        window.history.replaceState({ ...window.history.state }, "", next.toString());
      }
    }
    setProjectStatus("draft");
    setProjectVerdict(null);
    setProjectViews(null);
    setProjectPostUrl(null);
    setProjectPostId(null);
    resumePlayhead.current = null;
    const url = URL.createObjectURL(file);
    setMediaUrl(url);

    // Transfer the file while the browser reads local playback metadata.
    const uploadResult = api.uploadVideo(file, (progress, message) => {
      setAnalysisStatus({
        videoId: "pending", stage: "queued", message, progress,
        updatedAt: Date.now(), done: false,
      });
    }, { onNotice: setStatusText, shouldStop: () => stoppedActionRef.current }).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    const probed = await probeMedia(url);
    // The take opens in its own shape. A ratio the creator picked — or one a
    // saved project restored — stands instead; only an untouched frame follows
    // the file.
    if (!aspectChosen.current) {
      const detected = nearestAspect(probed.width, probed.height);
      if (detected) setAspect(detected);
    }
    setImportedShape(
      probed.width && probed.height
        ? { width: probed.width, height: probed.height }
        : null,
    );
    const initialTake: TakeSegment = {
      id: uid("take"),
      title: stem(file.name) || "Main take",
      start: 0,
      end: probed.duration,
      sourceStart: 0,
      sourceEnd: probed.duration,
    };
    setTakeSegments([initialTake]);
    setSelectedTakeId(initialTake.id);
    setTakeIn(0);
    setTakeOut(probed.duration);
    setProjectName(importedName);
    setSelection("take");
    // Nothing is said here. An upload is a file being handed over, not a
    // question: "Uploaded take.mp4" was the creator's own line put in their
    // mouth by the editor, and "Uploading video and detecting standout moments…"
    // was the AI narrating a job the progress bar already reports. The panel
    // switches to Moments by itself when the beats land.
    setTool("moments");

    try {
      // 1. Upload to backend
      const result = await uploadResult;
      if (!result.value) throw result.error;
      const nextVideo = result.value;
      setVideo(nextVideo);
      setAnalysisStatus({
        videoId: nextVideo.id,
        stage: "uploaded",
        message: "Upload complete. Preparing analysis.",
        updatedAt: Date.now(),
        done: false,
      });
      if (nextVideo.duration > 0) {
        setTakeOut(nextVideo.duration);
      }

      // Give the take a project of its own now that it has a video, so the
      // thread below belongs to this project and not to whatever was open
      // before. Deferring it to the debounced auto-save left a window where
      // analysis-time messages were filed under the pre-project key and then
      // vanished when the project id landed.
      await ensureProject({
        name: importedName,
        videoId: nextVideo.id,
        mediaUrl: api.videoFileUrl(nextVideo.id),
      });

      // 2. Poll for moments (propose_moments runs in a FastAPI background task).
      // Real Whisper on a genuinely long take can run well past a minute, so
      // give it room before declaring the tape momentless.
      const { foundMoments, latestStatus } = await pollMomentAnalysis(nextVideo.id);
      if (stoppedActionRef.current) return;

      setMoments(foundMoments);

      if (foundMoments.length > 0) {
        // Use the mode the toolbar is showing. Re-reading it from the server here
        // is what used to silently flip "Ask every time" back to auto-approve.
        if (aiPermissionMode === "auto") {
          // No label here, and no chat line per accept. autoApproveMoments moves
          // the progress loader itself; a percent set before it would only jump
          // backwards.
          await autoApproveMoments(foundMoments);
        }
        // Ask mode announces nothing on purpose. The panel has already switched
        // to Moments with Keep and Skip sitting on every beat, and that is the
        // prompt — a chat line restating it is noise nobody asked for.
      } else {
        const finalStatus =
          latestStatus?.done
            ? latestStatus
            : await api.getAnalysisStatus(nextVideo.id).catch(() => null);
        if (finalStatus) setAnalysisStatus(finalStatus);
        // Silent for the same reason: the status line already reports that no
        // moments surfaced, so this was the same sentence in two places.
      }
      setBusy(false);
    } catch (err: any) {
      setBusy(false);
      const failure = analysisFailure("Upload failed", err);
      setAnalysisStatus({
        videoId: video?.id ?? "unknown",
        stage: "error",
        ...failure,
        updatedAt: Date.now(),
        done: true,
      });
      // The status line already says the upload failed. A chat line here is the
      // editor talking about a job nobody asked it to narrate.
    }
  }

  async function handleDecideMoment(
    momentId: string,
    decision: "accept" | "reject",
  ) {
    setStartMinimizedOnRestore(false);
    setResumedProject(false);
    try {
      const updated = await api.decideMoment(momentId, decision);
      setMoments((prev) => prev.map((m) => (m.id === momentId ? updated : m)));

      if (decision === "accept") {
        const vidId = updated.videoId || video?.id;
        if (vidId) {
          const nextClips = await api.listClips(vidId);
          setClips(nextClips);
          serverClipIds.current = new Set(nextClips.map((c) => c.id));
          const newClip = nextClips.find((c) => c.momentId === momentId);
          if (newClip) {
            setSelectedClipId(newClip.id);
          }
        }
      }
      // No chat line. Keep and Skip are buttons, not a prompt, and the Moments
      // row already flips to Kept / Skipped (and "Cut created in Cuts"). Writing
      // it here is what put “Kept “…”. Cut created in Cuts.” in the thread.
    } catch {
      // Leave the row as it was. A failed decision stays pending, which is the
      // signal to try again — not a message in Mind.
    }
  }

  /** Strongest first - the detector scores each beat 0-100; unranked rows keep order. */
  function rankMoments(candidates: Moment[]): Moment[] {
    return [...candidates].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  }

  function overlapSeconds(a: { start: number; end: number }, b: { start: number; end: number }) {
    return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  }

  function momentForClip(clip: Clip, candidateMoments: Moment[]): Moment | null {
    const direct = candidateMoments.find((moment) => moment.id === clip.momentId);
    if (direct) return direct;

    let best: { moment: Moment; overlap: number } | null = null;
    for (const moment of candidateMoments) {
      const overlap = overlapSeconds(clip, moment);
      const clipDuration = Math.max(0.1, clip.end - clip.start);
      const momentDuration = Math.max(0.1, moment.end - moment.start);
      const coverage = overlap / Math.min(clipDuration, momentDuration);
      if (coverage < 0.55) continue;
      if (!best || overlap > best.overlap) best = { moment, overlap };
    }
    return best?.moment ?? null;
  }

  /**
   * Pick the actual strongest cut, not the first cut in the array. The main
   * signal is the detector's 0-100 moment score. If an older/local clip lost its
   * momentId, match by timestamp overlap before falling back to order.
   */
  function pickBestClip(candidateClips: Clip[], candidateMoments: Moment[]): Clip | null {
    const originalIndex = new Map(candidateClips.map((clip, index) => [clip.id, index]));
    const scoreFor = (clip: Clip) => momentForClip(clip, candidateMoments)?.score ?? 0;
    const ranked = [...candidateClips].sort((a, b) => {
      if (a.posted !== b.posted) return a.posted ? 1 : -1;
      const scoreDelta = scoreFor(b) - scoreFor(a);
      if (Math.abs(scoreDelta) > 0.01) return scoreDelta;
      const durationDelta = (b.end - b.start) - (a.end - a.start);
      if (Math.abs(durationDelta) > 0.01) return durationDelta;
      return (originalIndex.get(a.id) ?? 0) - (originalIndex.get(b.id) ?? 0);
    });
    return ranked[0] ?? null;
  }

  async function autoApproveMoments(nextMoments: Moment[]) {
    // One auto run at a time: the upload flow, the refresh-rejoin effect and
    // the resume path can all reach this for the same take, and two overlapping
    // runs are how two cuts used to go out together.
    if (autoApproveRunningRef.current) return;
    autoApproveRunningRef.current = true;
    try {
      await autoApproveMomentsOnce(nextMoments);
    } finally {
      autoApproveRunningRef.current = false;
    }
  }

  async function autoApproveMomentsOnce(nextMoments: Moment[]) {
    const rankedPending = rankMoments(
      nextMoments.filter((moment) => moment.status === "pending"),
    );
    const bestMoment = rankedPending[0] ?? null;
    const momentsToSkip = rankedPending.slice(1);
    const vidId = video?.id || nextMoments[0]?.videoId;
    if (!bestMoment && !vidId) return;
    taskFailureRef.current = null;
    setBusy(true);

    try {
      let nextClips: Clip[] = [];
      const decidedMoments: Moment[] = [];
      const acceptedMoments: Moment[] = [];
      if (bestMoment) {
        if (stoppedActionRef.current) return;
        setActionProgress({
          label: `Cutting best moment: "${bestMoment.label}"`,
          percent: 62,
        });
        const updated = await api.decideMoment(bestMoment.id, "accept");
        decidedMoments.push(updated);
        acceptedMoments.push(updated);
      }

      for (const moment of momentsToSkip) {
        if (stoppedActionRef.current) return;
        setActionProgress({
          label: `Skipping weaker moment: "${moment.label}"`,
          percent: 72,
        });
        const updated = await api.decideMoment(moment.id, "reject");
        decidedMoments.push(updated);
      }

      const momentsForPick = decidedMoments.length
        ? nextMoments.map(
            (moment) => decidedMoments.find((item) => item.id === moment.id) ?? moment,
          )
        : nextMoments;
      if (decidedMoments.length) {
        setMoments(momentsForPick);
      }

      if (vidId) {
        nextClips = await api.listClips(vidId);
        setClips(nextClips);
        serverClipIds.current = new Set(nextClips.map((clip) => clip.id));
      }

      const chosenMomentId = acceptedMoments[0]?.id;
      const bestClip =
        (chosenMomentId ? nextClips.find((clip) => clip.momentId === chosenMomentId) : null) ??
        pickBestClip(nextClips, momentsForPick);
      if (!bestClip || bestClip.posted) return;

      setSelectedClipId(bestClip.id);
      setTool("cuts");
      // Auto approve ships exactly one cut per take: the best one. If a cut from
      // this take is already live or going out, never add a second.
      if (nextClips.some((clip) => clip.posted) || publishingClipIds.current.size > 0) return;
      await shipToYouTube(bestClip);
    } finally {
      setBusy(false);
      setActionProgress(null); // never leave a finished bar on screen
    }
  }
  function handleReset() {
    setResumedProject(false);
    projectLoadToken.current += 1;
    isInitialLoad.current = false;
    loadedProject.current = null;
    prefetchedProject.current = null;
    setProjectToOpen(null);
    setProjectLoading(false);
    sourceUnavailableRef.current = false;
    setVideo(null);
    setAnalysisStatus(null);
    setMoments([]);
    setClips([]);
    serverClipIds.current.clear();
    setChecks([]);
    setBusy(false);
    setSelectedClipId(null);
    setMenu(null);
    setClipboard(null);
    setPast([]);
    setFuture([]);
    setPreviewRotate(0);
    setPreviewFlip(false);
    setAiPermissionMode("ask");
    // Persist it too: resetting local state alone left the stored mode on
    // "auto", and the next upload read that stale value straight back.
    void api.updateAiSettings("ask").catch(() => null);
    setCaptionTracks([]);
    setSelectedCaptionTrackId(null);
    setMediaUrl(null);
    setMediaDuration(0);
    setTakeSegments([]);
    setSelectedTakeId(null);
    projectIdRef.current = null;
    setProjectId(null);
    setSaveStatus("idle");
    setProjectStatus("draft");
    setProjectVerdict(null);
    setProjectViews(null);
    setProjectPostUrl(null);
    setProjectPostId(null);
    resumePlayhead.current = null;
    setTime(0);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.delete("project");
      window.history.replaceState({ ...window.history.state }, "", url.toString());
    }
    setTakeIn(0);
    setTakeOut(0);
    setTrimPulse(false);
    setFrames([]);
    setPeaks(null);
    setTime(0);
    setPlaying(false);
    setTool("take");
    setProjectName("Untitled");
    setMessages([]);
  }

  function takeStageFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("video/")) {
      const message = "Please choose a valid video file.";
      setUploadNotice(message);
      showStatus(message);
      return;
    }
    if (file.size > api.MAX_VIDEO_UPLOAD_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      const message = `This video is ${sizeMb} MB. Maximum upload size is ${api.MAX_VIDEO_UPLOAD_MB} MB.`;
      setUploadNotice(message);
      showStatus(message);
      return;
    }
    setUploadNotice(null);
    void handleUpload(file);
  }

  /* ---- Cuts: editing ---- */

  function handlePickClip(clipId: string) {
    setSelectedClipId(clipId);
  }

  function handleClipChange(next: Clip) {
    setClips((prev) => prev.map((c) => (c.id === next.id ? next : c)));
  }

  async function handleRemoveHashtag(clipId: string, hashtag: string) {
    const previous = clips;
    const localNext = clips.map((clip) =>
      clip.id === clipId
        ? {
            ...clip,
            hashtags: clip.hashtags.filter((tag) => tag !== hashtag),
          }
        : clip,
    );
    setClips(localNext);

    if (!serverClipIds.current.has(clipId)) {
      return;
    }

    try {
      const updated = await api.removeClipHashtag(clipId, hashtag);
      setClips((prev) =>
        prev.map((clip) => (clip.id === clipId ? updated : clip)),
      );
    } catch {
      setClips(previous);
    }
  }

  async function generateCaptionTrackForRange(input: {
    clipId: string;
    title: string;
    caption: string;
    start: number;
    end: number;
    language: CaptionLanguage;
  }) {
    const existing = captionTracks.find((track) => track.clipId === input.clipId);
    // Asking for captions is starting work, so a stop from an earlier action is
    // no longer in force; from here the stop button cancels this run instead.
    clearStoppedAction();
    taskFailureRef.current = null;
    setActionProgress({ label: "Queuing the caption run.", percent: 5 });

    let adopted: CaptionTrack | null = null;
    try {
      const queued = await api.generateCaptionTrack({
        ...input,
        videoId: video?.id,
        aspect,
      });
      setActionProgress({ label: queued.message, percent: queued.progress });

      // Reading the take through whisper takes far too long to hold a request
      // open for, so the job runs on the server and the bar follows its
      // progress: the share of the audio actually decoded, not a timer.
      const { track, stopped } = await pollCaptionJob(
        input.clipId,
        (job) => setActionProgress({ label: job.message, percent: job.progress }),
        () => stoppedActionRef.current,
      );
      if (stopped) return; // cancelled: leave the panel as the user left it
      if (track) {
        adopted = {
          ...track,
          id: existing?.id ?? track.id,
          fontFamily: existing?.fontFamily ?? track.fontFamily,
          fontSource: existing?.fontSource ?? track.fontSource,
        };
      }
    } catch {
      // Unreachable backend, or a job that reported an error. Fall back below.
    } finally {
      setActionProgress(null); // never leave a finished bar on screen
    }

    const nextTrack: CaptionTrack =
      adopted ??
      (() => {
        const fallbackClip: Clip = {
          id: input.clipId,
          momentId: input.clipId,
          videoId: video?.id ?? "take",
          title: input.title,
          caption: input.caption,
          hashtags: [],
          tags: [],
          start: input.start,
          end: input.end,
          posted: false,
        };
        return {
          id: existing?.id ?? uid("captrack"),
          clipId: input.clipId,
          language: input.language,
          fontFamily: existing?.fontFamily ?? "Inter",
          fontSource: existing?.fontSource ?? "system",
          // No audio was read, so these timings are spread across the cut
          // rather than heard. The panel says which, so a guess is never
          // presented as word-accurate.
          source: "estimated" as const,
          segments: buildCaptionSegments(fallbackClip, input.language),
        };
      })();

    setCaptionTracks((prev) => [
      nextTrack,
      ...prev.filter((track) => track.clipId !== input.clipId),
    ]);
    setSelectedCaptionTrackId(nextTrack.id);
    setTool("caption");
  }

  async function handleGenerateCaptions(clipId: string, language: CaptionLanguage) {
    setStartMinimizedOnRestore(false);
    setResumedProject(false);
    const clip = clips.find((item) => item.id === clipId);
    if (!clip) return;
    await generateCaptionTrackForRange({
      clipId,
      title: clip.title,
      caption: clip.caption,
      start: clip.start,
      end: clip.end,
      language,
    });
    setSelectedClipId(clipId);
  }

  async function generateCaptionsFromTransport() {
    const clip = selectedClipId ? clips.find((item) => item.id === selectedClipId) : null;
    if (clip) {
      await handleGenerateCaptions(clip.id, "en");
      return;
    }
    if (!video && !mediaUrl) return;
    await generateCaptionTrackForRange({
      clipId: "take_captions",
      title: projectName || "Main take",
      caption: projectName || "Main take",
      start: 0,
      end: activeTimelineDuration,
      language: "en",
    });
  }

  function handleCaptionTrackChange(track: CaptionTrack) {
    setCaptionTracks((prev) =>
      prev.map((item) => (item.id === track.id ? track : item)),
    );
    setSelectedCaptionTrackId(track.id);
  }

  async function loadInstalledFonts() {
    if (typeof window === "undefined") return;
    const queryLocalFonts = (window as any).queryLocalFonts;
    if (typeof queryLocalFonts !== "function") {
      return;
    }
    try {
      const fonts = await queryLocalFonts();
      const names: string[] = Array.from(
        new Set(
          fonts
            .map((font: any) => String(font.family || "").trim())
            .filter(Boolean),
        ),
      ) as string[];
      names.sort((a, b) => a.localeCompare(b));
      if (names.length > 0) {
        setFontChoices((prev) => Array.from(new Set([...prev, ...names])));
      }
    } catch {
      // Permission denied leaves the web-safe list in place. Not a chat event.
    }
  }

  // Snapshot the current clips before a structural change, so undo/redo can
  // step through the timeline edits. Caption typing is intentionally left out.
  function commit(next: Clip[]) {
    setPast((p) => [...p.slice(-49), clips]);
    setFuture([]);
    setClips(next);
  }

  function undo() {
    if (takePast.length > 0) {
      const prev = takePast[takePast.length - 1];
      setTakeFuture((f) => [takeSegments, ...f].slice(0, 50));
      setTakeSegments(prev);
      setTakePast((p) => p.slice(0, -1));
      setSelectedTakeId(prev[0]?.id ?? null);
      setTime(0);
      seek(0);
      return;
    }
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setFuture((f) => [clips, ...f].slice(0, 50));
    setClips(prev);
    setPast((p) => p.slice(0, -1));
  }

  function redo() {
    if (takeFuture.length > 0) {
      const next = takeFuture[0];
      setTakePast((p) => [...p, takeSegments].slice(-50));
      setTakeSegments(next);
      setTakeFuture((f) => f.slice(1));
      setSelectedTakeId(next[0]?.id ?? null);
      setTime(0);
      seek(0);
      return;
    }
    if (future.length === 0) return;
    const next = future[0];
    setPast((p) => [...p, clips].slice(-50));
    setClips(next);
    setFuture((f) => f.slice(1));
  }

  function rememberTakeEdit() {
    setTakePast((p) => [...p.slice(-49), takeSegments]);
    setTakeFuture([]);
  }

  function handleClipMove(clipId: string, nextStart: number, nextEnd: number) {
    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId ? { ...c, start: nextStart, end: nextEnd } : c
      )
    );
  }

  function handleClipMoveCommit(clipId: string, nextStart: number, nextEnd: number) {
    const next = clips.map((c) =>
      c.id === clipId ? { ...c, start: nextStart, end: nextEnd } : c
    );
    commit(next);
    const movedClip = next.find((c) => c.id === clipId);
    if (movedClip) {
      void api.updateClip(clipId, { start: nextStart, end: nextEnd }).catch(() => {});
    }
  }

  function splitClip(id: string) {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    const at = time;
    if (at <= clip.start + 0.05 || at >= clip.end - 0.05) {
      return;
    }
    const baseTitle = clip.title.replace(/ · part \d+$/i, "");
    const left: Clip = {
      ...clip,
      end: at,
      title: `${baseTitle} · part 1`,
    };
    const right: Clip = {
      ...clip,
      id: uid("clip"),
      title: `${baseTitle} · part 2`,
      start: at,
      end: clip.end,
      posted: false,
      postId: undefined,
      postUrl: undefined,
      frozen: false,
    };
    commit(clips.flatMap((c) => (c.id === id ? [left, right] : [c])));
    setSelectedClipId(right.id);
  }

  function duplicateClip(id: string) {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    const copy: Clip = {
      ...clip,
      id: uid("clip"),
      title: `${clip.title} copy`,
      posted: false,
      postId: undefined,
      postUrl: undefined,
    };
    const idx = clips.findIndex((c) => c.id === id);
    commit([...clips.slice(0, idx + 1), copy, ...clips.slice(idx + 1)]);
    setSelectedClipId(copy.id);
  }

  function deleteClip(id: string) {
    const idx = clips.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const next = clips.filter((c) => c.id !== id);
    commit(next);
    if (selectedClipId === id) {
      const fallback = next[idx] ?? next[idx - 1] ?? null;
      setSelectedClipId(fallback ? fallback.id : null);
    }
    setCaptionTracks((prev) => prev.filter((track) => track.clipId !== id));
    if (captionTracks.some((track) => track.clipId === id)) {
      setSelectedCaptionTrackId(null);
    }
    if (menu?.clipId === id) setMenu(null);
  }

  function copyClip(id: string) {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    setClipboard({ ...clip });
  }

  function cutClip(id: string) {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    setClipboard({ ...clip });
    deleteClip(id);
  }

  function pasteAfter(targetId: string | null) {
    if (!clipboard) return;
    const dup: Clip = {
      ...clipboard,
      id: uid("clip"),
      title: `${clipboard.title} copy`,
      posted: false,
      postId: undefined,
      postUrl: undefined,
    };
    const idx = targetId
      ? clips.findIndex((c) => c.id === targetId)
      : clips.length - 1;
    const at = idx < 0 ? clips.length : idx + 1;
    commit([...clips.slice(0, at), dup, ...clips.slice(at)]);
    setSelectedClipId(dup.id);
  }

  function freezeClip(id: string) {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    commit(clips.map((c) => (c.id === id ? { ...c, frozen: !c.frozen } : c)));
  }

  function regenCaption(id: string) {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    if (clip.posted) {
      return;
    }
    void handleGenerateCaptions(id, "en");
  }

  function momentCovering(clip: Clip, beats: Moment[]): Moment | undefined {
    return (
      beats.find((moment) => moment.id === clip.momentId) ??
      beats.find((moment) => moment.start < clip.end && moment.end > clip.start)
    );
  }

  async function reanalyzeTake() {
    if (!video?.id || busy) return;
    setStartMinimizedOnRestore(false);
    setResumedProject(false);
    clearStoppedAction();
    setTool("moments");
    taskFailureRef.current = null;
    setBusy(true);
    setRegeneratingMoments(true);
    setMoments([]);
    setAnalysisStatus({
      videoId: video.id,
      stage: "queued",
      message: "Re-analyzing the take.",
      updatedAt: Date.now(),
      done: false,
    });
    try {
      setActionProgress({ label: "Finding moments again", percent: 18 });
      const started = await api.retryAnalysis(video.id);
      setAnalysisStatus(started);
      const { foundMoments, latestStatus } = await pollMomentAnalysis(video.id);
      if (stoppedActionRef.current) return;
      setMoments(foundMoments);
      if (latestStatus) setAnalysisStatus(latestStatus);

      const drafts = clips.filter(
        (clip) => !clip.posted && serverClipIds.current.has(clip.id),
      );
      if (drafts.length > 0) {
        setActionProgress({
          label: "Rewriting titles, descriptions, and hashtags",
          percent: 72,
        });
        const rewritten = new Map<string, Clip>();
        for (const clip of drafts) {
          const beat = momentCovering(clip, foundMoments);
          try {
            const next = await api.rewriteClip(clip.id, {
              label: beat?.label ?? clip.title,
              reason: beat?.reason,
            });
            rewritten.set(clip.id, next);
          } catch {
            /* A posted or missing cut keeps the copy it already has. */
          }
        }
        if (rewritten.size > 0) {
          setClips((prev) => prev.map((clip) => rewritten.get(clip.id) ?? clip));
        }
      }
      setActionProgress({ label: "Re-analysis complete", percent: 100 });
      await sleep(1200);
    } catch (err: any) {
      const failure = analysisFailure("Re-analysis failed", err);
      setAnalysisStatus({
        videoId: video.id,
        stage: "error",
        ...failure,
        updatedAt: Date.now(),
        done: true,
      });
    } finally {
      setBusy(false);
      setRegeneratingMoments(false);
      setActionProgress(null);
    }
  }

  function rerunAnalysis(_id: string) {
    void reanalyzeTake();
  }

  async function downloadRenderedClip(clip: Clip) {
    if (typeof document === "undefined") return;
    // Export is render-only. Posted clips are immutable for edits, but they must
    // still be downloadable, so do not PATCH them before rendering.
    const ready = clip.posted && serverClipIds.current.has(clip.id)
      ? clip
      : await ensureServerClip(clip);
    const track = captionTracks.find((item) => item.clipId === ready.id || item.clipId === clip.id) ?? null;
    const rendered = await api.renderClip(ready.id, track);
    serverClipIds.current.add(rendered.id);

    const link = document.createElement("a");
    link.href = api.clipFileUrl(rendered.id);
    link.download = `${fileSlug(rendered.title || clip.title)}.mp4`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function downloadClip(id: string) {
    const clip = clips.find((c) => c.id === id);
    if (clip) {
      void downloadRenderedClip(clip).catch((err: any) =>
        pushMind(`Download failed: ${err.message || err}`),
      );
      return;
    }
  }

  /* ---- Take: edit the main clip (the take), not a cut ---- */

  function makeTakeClip(start: number, end: number, label: string): Clip {
    const momentId = uid("mom");
    return {
      id: uid("clip"),
      momentId,
      videoId: video?.id ?? "take",
      title: label,
      caption: `${label}\n\nCut from the take.`,
      hashtags: ["#encore", "#shorts", "#bts"],
      tags: ["take", "encore"],
      start,
      end,
      posted: false,
    };
  }

  const takeHi = () => (takeOut > 0 ? takeOut : duration);

  function clamp(val: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, val));
  }

  function alignSegmentsToLeft(segments: TakeSegment[]): TakeSegment[] {
    if (segments.length === 0) return [];
    let currentStart = 0;
    return segments.map((seg) => {
      const srcStart = seg.sourceStart !== undefined ? seg.sourceStart : seg.start;
      const srcEnd = seg.sourceEnd !== undefined ? seg.sourceEnd : seg.end;
      const dur = Math.max(srcEnd - srcStart, 0.1);
      const updated: TakeSegment = {
        ...seg,
        start: currentStart,
        end: currentStart + dur,
        sourceStart: srcStart,
        sourceEnd: srcEnd,
      };
      currentStart += dur;
      return updated;
    });
  }

  function timelineToSourceTime(
    t: number,
    segments: TakeSegment[],
    fallbackTakeIn: number,
    fallbackTakeOut: number,
    mediaDur: number
  ): number {
    if (segments && segments.length > 0) {
      const seg =
        segments.find((s) => t >= s.start - 0.001 && t <= s.end + 0.001) ||
        (t < segments[0].start ? segments[0] : segments[segments.length - 1]);
      if (seg) {
        const srcStart = seg.sourceStart !== undefined ? seg.sourceStart : seg.start;
        const offset = Math.max(0, t - seg.start);
        return srcStart + offset;
      }
    }
    return fallbackTakeIn + t;
  }

  function sourceToTimelineTime(
    srcTime: number,
    segments: TakeSegment[],
    fallbackTakeIn: number
  ): number {
    if (segments && segments.length > 0) {
      const seg = segments.find((s) => {
        const srcStart = s.sourceStart !== undefined ? s.sourceStart : s.start;
        const srcEnd = s.sourceEnd !== undefined ? s.sourceEnd : s.end;
        return srcTime >= srcStart - 0.05 && srcTime <= srcEnd + 0.05;
      });
      if (seg) {
        const srcStart = seg.sourceStart !== undefined ? seg.sourceStart : seg.start;
        return seg.start + Math.max(0, srcTime - srcStart);
      }
    }
    return Math.max(0, srcTime - fallbackTakeIn);
  }

  function splitTake() {
    if (!video && duration <= 0 && (!takeSegments || takeSegments.length === 0)) return;
    const atTimeline = time;
    const segments =
      takeSegments.length > 0
        ? takeSegments
        : [
            {
              id: uid("take"),
              title: projectName || "Main take",
              start: 0,
              end: duration,
              sourceStart: takeIn,
              sourceEnd: takeOut > 0 ? takeOut : duration,
            },
          ];

    // Find the take segment under the playhead
    const targetSeg =
      segments.find((s) => atTimeline > s.start + 0.05 && atTimeline < s.end - 0.05) ||
      (selectedTakeId ? segments.find((s) => s.id === selectedTakeId) : segments[0]);

    if (!targetSeg || atTimeline <= targetSeg.start + 0.05 || atTimeline >= targetSeg.end - 0.05) {
      return;
    }

    const srcStart = targetSeg.sourceStart !== undefined ? targetSeg.sourceStart : targetSeg.start;
    const srcEnd = targetSeg.sourceEnd !== undefined ? targetSeg.sourceEnd : targetSeg.end;
    const offsetInSeg = atTimeline - targetSeg.start;
    const srcSplit = srcStart + offsetInSeg;

    const baseTitle = targetSeg.title.replace(/ · part \d+$/i, "");
    const left: TakeSegment = {
      ...targetSeg,
      title: `${baseTitle} · part 1`,
      sourceStart: srcStart,
      sourceEnd: srcSplit,
    };
    const right: TakeSegment = {
      id: uid("take"),
      title: `${baseTitle} · part 2`,
      start: atTimeline,
      end: targetSeg.end,
      sourceStart: srcSplit,
      sourceEnd: srcEnd,
    };

    const nextSegments = segments.flatMap((s) =>
      s.id === targetSeg.id ? [left, right] : [s]
    );

    // Automatically move to the left side, aligning with the start of the timeline
    const aligned = alignSegmentsToLeft(nextSegments);
    rememberTakeEdit();
    setTakeSegments(aligned);

    const rightSegInAligned = aligned.find((s) => s.id === right.id);
    if (rightSegInAligned) {
      setSelectedTakeId(rightSegInAligned.id);
    }
  }

  function handleSplit() {
    splitTake();
  }

  function handleTakeSegmentMove(takeId: string, nextStart: number, nextEnd: number) {
    setTakeSegments((prev) =>
      prev.map((s) =>
        s.id === takeId ? { ...s, start: nextStart, end: nextEnd } : s
      )
    );
  }

  function handleTakeSegmentMoveCommit(
    takeId: string,
    nextStart: number,
    nextEnd: number,
    mode?: "move" | "trim-l" | "trim-r"
  ) {
    const existingIndex = takeSegments.findIndex((s) => s.id === takeId);
    if (existingIndex === -1) {
      if (mode === "trim-l" || mode === "trim-r") {
        handleTakeTrim(nextStart, nextEnd);
      }
      return;
    }

    rememberTakeEdit();
    setTakeSegments((prev) => {
      const segIndex = prev.findIndex((s) => s.id === takeId);
      if (segIndex === -1) return prev;

      const target = prev[segIndex];
      const origSourceStart =
        target.sourceStart !== undefined ? target.sourceStart : target.start;
      const origSourceEnd =
        target.sourceEnd !== undefined ? target.sourceEnd : target.end;

      let updatedTarget: TakeSegment = { ...target };

      if (mode === "trim-l") {
        const dt = nextStart - target.start;
        const newSrcStart = clamp(origSourceStart + dt, 0, origSourceEnd - 0.2);
        updatedTarget = {
          ...target,
          sourceStart: newSrcStart,
          sourceEnd: origSourceEnd,
        };
      } else if (mode === "trim-r") {
        const dt = nextEnd - target.end;
        const rawDur = mediaDuration > 0 ? mediaDuration : 999999;
        const newSrcEnd = clamp(origSourceEnd + dt, origSourceStart + 0.2, rawDur);
        updatedTarget = {
          ...target,
          sourceStart: origSourceStart,
          sourceEnd: newSrcEnd,
        };
      } else {
        // "move": horizontal repositioning
        updatedTarget = {
          ...target,
          start: nextStart,
          end: nextEnd,
        };
        const moved = prev.map((s) => (s.id === takeId ? updatedTarget : s));
        persistProjectPatch({ takeSegments: moved });
        return moved;
      }

      // Automatically move to the left side, aligning with the start of the timeline
      const updatedList = prev.map((s) => (s.id === takeId ? updatedTarget : s));
      const aligned = alignSegmentsToLeft(updatedList);

      const first = aligned[0];
      if (first && first.sourceStart !== undefined) {
        setTakeIn(first.sourceStart);
      }
      const last = aligned[aligned.length - 1];
      if (last && last.sourceEnd !== undefined) {
        setTakeOut(last.sourceEnd);
      }
      persistProjectPatch({
        takeIn: first?.sourceStart ?? takeIn,
        takeOut: last?.sourceEnd ?? takeOut,
        takeSegments: aligned,
      });

      return aligned;
    });
  }

  function handleTakeTrim(nextIn: number, nextOut: number) {
    rememberTakeEdit();
    setTakeIn(nextIn);
    setTakeOut(nextOut);
    const dur = Math.max(nextOut - nextIn, 0.2);
    const nextSegments =
      takeSegments.length <= 1
        ? [
            {
              id: takeSegments[0]?.id || uid("take"),
              title: takeSegments[0]?.title || projectName || "Main take",
              start: 0,
              end: dur,
              sourceStart: nextIn,
              sourceEnd: nextOut,
            },
          ]
        : alignSegmentsToLeft(
            takeSegments.map((s) =>
              s.id === (selectedTakeId || takeSegments[0].id)
                ? {
                    ...s,
                    sourceStart: nextIn,
                    sourceEnd: nextOut,
                  }
                : s,
            ),
          );
    setTakeSegments(nextSegments);
    persistProjectPatch({ takeIn: nextIn, takeOut: nextOut, takeSegments: nextSegments });
    setTime(0);
    seek(0);
  }

  function trimTakeToPlayhead(edge: "left" | "right") {
    if ((!video && duration <= 0) || activeTimelineDuration <= 0) return;
    const at = clamp(time, 0, activeTimelineDuration);
    const sourceAt = timelineToSourceTime(
      at,
      takeSegments,
      takeIn,
      takeOut,
      mediaDuration,
    );

    if (takeSegments.length <= 1) {
      const currentIn = takeSegments[0]?.sourceStart ?? takeIn;
      const currentOut = takeSegments[0]?.sourceEnd ?? (takeOut > 0 ? takeOut : duration);
      if (edge === "left") {
        if (sourceAt <= currentIn + 0.1) {
          return;
        }
        handleTakeTrim(sourceAt, currentOut);
        return;
      }
      if (sourceAt >= currentOut - 0.1) {
        return;
      }
      handleTakeTrim(currentIn, sourceAt);
      return;
    }

    const target =
      takeSegments.find((s) => at >= s.start - 0.05 && at <= s.end + 0.05) ??
      (selectedTakeId ? takeSegments.find((s) => s.id === selectedTakeId) : null);
    if (!target) return;

    const sourceStart = target.sourceStart ?? target.start;
    const sourceEnd = target.sourceEnd ?? target.end;
    if (edge === "left" && sourceAt <= sourceStart + 0.1) {
      return;
    }
    if (edge === "right" && sourceAt >= sourceEnd - 0.1) {
      return;
    }

    rememberTakeEdit();
    const next = alignSegmentsToLeft(
      takeSegments.map((segment) =>
        segment.id === target.id
          ? {
              ...segment,
              sourceStart: edge === "left" ? sourceAt : sourceStart,
              sourceEnd: edge === "right" ? sourceAt : sourceEnd,
            }
          : segment,
      ),
    );
    setTakeSegments(next);
    setSelectedTakeId(target.id);
    setTime(0);
    seek(0);
  }

  function getActivePlaybackBounds(currentTime: number): { inPoint: number; outPoint: number } {
    if (takeSegments && takeSegments.length > 0) {
      const currentSeg = takeSegments.find(
        (s) => currentTime >= s.start - 0.05 && currentTime <= s.end + 0.05
      );
      if (currentSeg) {
        return { inPoint: currentSeg.start, outPoint: currentSeg.end };
      }
      if (selectedTakeId) {
        const sel = takeSegments.find((s) => s.id === selectedTakeId);
        if (sel) return { inPoint: sel.start, outPoint: sel.end };
      }
      const minIn = Math.min(...takeSegments.map((s) => s.start));
      const maxOut = Math.max(...takeSegments.map((s) => s.end));
      return { inPoint: minIn, outPoint: maxOut };
    }

    const inPoint = takeIn;
    const outPoint = takeOut > 0 ? takeOut : duration;
    return { inPoint, outPoint };
  }

  function duplicateTake() {
    if (!video) return;
    const clip = makeTakeClip(takeIn, takeHi(), `${projectName} (full take)`);
    commit([clip, ...clips]);
    setSelectedClipId(clip.id);
    setTool("cuts");
  }

  function cutTakeAtPlayhead() {
    if (!video) return;
    const hi = takeHi();
    const start = Math.min(Math.max(time, takeIn), Math.max(takeIn, hi - 1));
    const end = Math.min(start + 15, hi);
    if (end <= start + 0.1) {
      return;
    }
    const clip = makeTakeClip(start, end, "New cut");
    commit([...clips, clip]);
    setSelectedClipId(clip.id);
    setTool("cuts");
  }

  function deleteCaptionTrack(trackId: string) {
    setCaptionTracks((prev) => prev.filter((track) => track.id !== trackId));
    if (selectedCaptionTrackId === trackId) setSelectedCaptionTrackId(null);
    if (selection === "caption") setSelection(null);
  }

  function deleteTakeSegment(takeId?: string | null) {
    if (!video && takeSegments.length === 0 && duration <= 0) return;
    const targetId = takeId || selectedTakeId;
    if (takeSegments.length > 1 && targetId) {
      rememberTakeEdit();
      setTakeSegments((prev) => {
        const next = prev.filter((s) => s.id !== targetId);
        const aligned = alignSegmentsToLeft(next);
        if (aligned.length > 0) setSelectedTakeId(aligned[0].id);
        setTime(0);
        seek(0);
        return aligned;
      });
      return;
    }
    // The last video on the timeline. Remove that video only — the project,
    // its name, and its chat stay. handleReset was clearing all of those.
    rememberTakeEdit();
    setTakeSegments([]);
    setSelectedTakeId(null);
    setVideo(null);
    setMediaUrl(null);
    setMediaDuration(0);
    setMoments([]);
    setAnalysisStatus(null);
    setFrames([]);
    setPeaks(null);
    setTakeIn(0);
    setTakeOut(0);
    setTime(0);
    setPlaying(false);
    if (selection === "take") setSelection(null);
  }

  function deleteSelected() {
    if (selection === "caption" && selectedCaptionTrackId) {
      deleteCaptionTrack(selectedCaptionTrackId);
      return;
    }
    if (selection === "clip" && selectedClipId) {
      deleteClip(selectedClipId);
      return;
    }
    deleteTakeSegment(selectedTakeId);
  }

  function trimTake() {
    if (!video) return;
    setTrimPulse(true);
    window.setTimeout(() => setTrimPulse(false), 1600);
  }

  function downloadTake() {
    if (!video || !mediaUrl || typeof document === "undefined") return;
    const link = document.createElement("a");
    link.href = mediaUrl;
    link.download = `${fileSlug(projectName)}.mp4`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function onTakeAction(action: ClipMenuAction) {
    switch (action) {
      case "split":
        if (clips.length === 0) handleSplit();
        break;
      case "trim":
        if (clips.length === 0) trimTake();
        break;
      case "duplicate":
        if (clips.length === 0) duplicateTake();
        break;
      case "delete":
        deleteTakeSegment(selectedTakeId);
        break;
      case "download":
        downloadTake();
        break;
      case "rerun-analysis":
        void reanalyzeTake();
        break;
      default:
        break;
    }
  }

  /* ---- Context menu + transport edit dispatch ---- */

  function openMenu(clipId: string, x: number, y: number) {
    setSelectedClipId(clipId);
    setSelection("clip");
    setMenu({ kind: "clip", clipId, x, y });
  }

  function openTakeMenu(takeId: string | null, x: number, y: number) {
    if (takeId) setSelectedTakeId(takeId);
    setSelection("take");
    setMenu({ kind: "take", clipId: takeId, x, y });
  }

  function onMenuAction(action: ClipMenuAction) {
    const current = menu;
    setMenu(null);
    if (!current) return;
    if (current.kind === "take") {
      onTakeAction(action);
      return;
    }
    const id = current.clipId;
    if (!id) return;
    switch (action) {
      case "split":
        splitClip(id);
        break;
      case "copy":
        copyClip(id);
        break;
      case "cut":
        cutClip(id);
        break;
      case "paste":
        pasteAfter(id);
        break;
      case "duplicate":
        duplicateClip(id);
        break;
      case "delete":
        deleteClip(id);
        break;
      case "download":
        downloadClip(id);
        break;
      case "freeze":
        freezeClip(id);
        break;
      case "regen-caption":
        regenCaption(id);
        break;
      case "rerun-analysis":
        rerunAnalysis(id);
        break;
      default:
        // replace / transcript / separate-audio / split-scene: disabled for now
        break;
    }
  }

  function onTransportEdit(edit: TransportEdit) {
    switch (edit) {
      case "undo":
        undo();
        break;
      case "redo":
        redo();
        break;
      case "delete":
        deleteSelected();
        break;
      case "cut":
        if (clips.length === 0) handleSplit();
        break;
      case "captions":
        void generateCaptionsFromTransport();
        break;
      case "trim-left":
        if (clips.length === 0) trimTakeToPlayhead("left");
        break;
      case "trim-right":
        if (clips.length === 0) trimTakeToPlayhead("right");
        break;
    }
  }

  /* ---- Export ---- */

  const exportClip =
    clips.find((clip) => clip.id === selectedClipId) ??
    clips.find((clip) => !clip.posted) ??
    clips[0] ??
    null;

  const previewCaptionTrack =
    (selectedClipId
      ? captionTracks.find((track) => track.clipId === selectedClipId)
      : null) ??
    (selectedCaptionTrackId
      ? captionTracks.find((track) => track.id === selectedCaptionTrackId)
      : null) ??
    captionTracks.find((track) =>
      track.segments.some((segment) => time >= segment.start && time <= segment.end),
    ) ??
    null;

  const previewCaptionSegment =
    previewCaptionTrack?.segments.find(
      (segment) => time >= segment.start && time <= segment.end,
    ) ?? null;

  // The imported file's real shape, for the Take panel's note. Read off the file
  // at import time; a project reopened later reads the dimensions the server
  // recorded alongside the upload, so the note survives a reload.
  const takeShape =
    importedShape ??
    (video?.width && video?.height ? { width: video.width, height: video.height } : null);
  const takeShapeLabel = takeShape
    ? `${takeShape.width}×${takeShape.height} · ${nearestAspect(takeShape.width, takeShape.height) ?? aspect}`
    : null;

  /** Publishes a cut and comes back with the verdict — the real YouTube / API path. */
  /**
   * Guarantee the clip exists on the backend with its current copy before we
   * post it. Clips the server already knows are PATCHed first, so caption/title
   * and trim edits actually ship (instead of the stale server copy); local cuts
   * from the editing tools are created from their range, so they stop 404-ing on
   * publish. Returns the server clip whose id the post endpoint will accept.
   */
  async function ensureServerClip(clip: Clip): Promise<Clip> {
    const clipVideoId = video?.id || clip.videoId;
    if (!clipVideoId) throw new Error("Upload a take before publishing.");
    if (serverClipIds.current.has(clip.id)) {
      const patched = await api.updateClip(clip.id, {
        title: clip.title,
        caption: clip.caption,
        hashtags: clip.hashtags,
        tags: clip.tags,
        start: clip.start,
        end: clip.end,
      });
      serverClipIds.current.add(patched.id);
      return patched;
    }
    const created = await api.createClip({
      videoId: clipVideoId,
      start: clip.start,
      end: clip.end,
      title: clip.title,
      caption: clip.caption,
      hashtags: clip.hashtags,
      tags: clip.tags,
      momentId: clip.momentId,
      label: clip.title,
    });
    serverClipIds.current.add(created.id);
    return created;
  }

  async function shipToYouTube(clip: Clip): Promise<boolean> {
    const publishKey = clip.id;
    if (clip.posted || publishingClipIds.current.has(publishKey) || publishedClipIds.current.has(publishKey)) {
      return false;
    }
    taskFailureRef.current = null;
    publishingClipIds.current.add(publishKey);
    let serverPublishKey: string | null = null;
    setStatusText(null);
    try {
      setActionProgress({ label: `Preparing "${clip.title}"`, percent: 36 });
      const ready = await ensureServerClip(clip);
      if (publishedClipIds.current.has(ready.id)) return false;
      serverPublishKey = ready.id;
      activePublishRef.current = { localId: clip.id, serverId: ready.id };
      publishingClipIds.current.add(ready.id);
      setActionProgress({
        label: `Publishing "${clip.title}" to YouTube`,
        percent: 35,
      });
      const { postId, postUrl } = await api.postClip(ready.id,
        { onNotice: setStatusText, shouldStop: () => stoppedActionRef.current },
        (job) => setActionProgress((previous) => ({ label: job.message, percent: Math.max(previous?.percent ?? 0, job.progress ?? 35) })),
      );
      publishedClipIds.current.add(clip.id);
      publishedClipIds.current.add(ready.id);
      setActionProgress({ label: `Published "${clip.title}"`, percent: 100 });
      setClips((prev) =>
        prev.map((c) =>
          c.id === clip.id || c.id === ready.id ? { ...ready, posted: true, postId, postUrl } : c,
        ),
      );
      if (selectedClipId === clip.id) setSelectedClipId(ready.id);
      setProjectStatus("posted");
      setProjectPostUrl(postUrl);
      setProjectPostId(postId);
      const postedMessage = `Posted "${clip.title}" to YouTube. Watch it here: ${postUrl}`;
      const messageKey = `${postId}:${postUrl}`;
      const shouldSaveMessage = !publishedMessageKeys.current.has(messageKey);
      if (shouldSaveMessage) {
        publishedMessageKeys.current.add(messageKey);
        pushMind(postedMessage, false);
      }
      // Create the project first if this session never saved one, then file the
      // link in its thread. Writing it anywhere else loses it: the loader
      // replaces the thread the moment a project id arrives, so a line filed
      // under the pre-project key is gone as soon as the id lands.
      const thread = projectIdRef.current ?? (await ensureProject());
      if (thread && shouldSaveMessage) {
        await api.saveEditorEvent(thread, postedMessage).catch(() => null);
      }
      const postedClips = clips.map((c) =>
        c.id === clip.id ? { ...ready, posted: true, postId, postUrl } : c,
      );
      try {
        const postedOutcome = {
          status: "posted" as const,
          postUrl,
          postId,
        };
        // `thread` is a real project id by now — ensureProject above created the
        // row if this session did not have one — so this is always an update of
        // a project that exists, never the second save of a new one.
        if (thread) {
          await api.updateProject(thread, { ...postedOutcome, clips: postedClips });
        }
      } catch {
        /* Backend post verification has already been recorded by /api/posts. */
      }

      // No navigation here: publishing must not yank the creator off the
      // timeline mid-session. The chat reply already carries the link.
      //
      // And no grading. A Short reads ~0 views for hours, so checking here used
      // to always come back "Flop" — telling the creator their hook had failed
      // seconds after it went up, and feeding that flop to the playbook. The
      // backend now refuses to grade a fresh post; this stops asking it to and
      // reports the wait instead.
      const check = await api.checkPost(postId).catch(() => null);
      if (!check) return true; // Analytics failure cannot turn a verified upload into a failed publish.
      setChecks((prev) => [check, ...prev]);
      setProjectViews(check.views);
      // A narrowed local rather than a boolean: it is what keeps "pending" out
      // of setProjectVerdict and the project's stored verdict field, both of
      // which only accept a real grade.
      const verdict = check.verdict === "pending" ? null : check.verdict;
      if (verdict) {
        setProjectStatus("checked");
        setProjectVerdict(verdict);
      }
      // Deliberately not announced in the chat, in either branch. A grade lands
      // seconds or hours after the post went up and nothing the creator typed is
      // being answered by it — the verdict reaches them through the project, the
      // Cuts panel and Analytics regardless. Without a verdict the project is
      // left on "posted" rather than "checked", so History keeps offering
      // Continue instead of a re-cut for a post that was never judged.
      // Persist immediately so History swaps Continue → Re-cut even if they
      // leave before the debounced auto-save fires.
      try {
        const outcome = {
          status: (verdict ? "checked" : "posted") as "checked" | "posted",
          ...(verdict ? { verdict } : {}),
          views: check.views,
          postUrl,
          postId,
        };
        if (thread) {
          await api.updateProject(thread, outcome);
        }
      } catch {
        /* auto-save still has the new fields in its deps */
      }
      // Hold 100% long enough to paint. Clearing in the same turn as the post
      // returns is why the bar never looked finished — it jumped off 92 (or
      // 100) before the browser drew the last frame.
      await sleep(1400);
      return true;
    } catch (err: any) {
      showStatus(taskFailureRef.current = errorText("Publish failed", err));
      return false;
    } finally {
      publishingClipIds.current.delete(clip.id);
      if (serverPublishKey) publishingClipIds.current.delete(serverPublishKey);
      if (activePublishRef.current?.localId === clip.id) activePublishRef.current = null;
      setActionProgress(null);
    }
  }
  async function handleExport(target: ExportTarget) {
    setStartMinimizedOnRestore(false);
    setResumedProject(false);
    const clip = exportClip;
    if (!clip || exporting) return;
    setSelectedClipId(clip.id);
    setExporting(target);

    if (target === "device") {
      try {
        await downloadRenderedClip(clip);
      } catch (err: any) {
        showStatus(taskFailureRef.current = errorText("Export failed", err));
      }
      setExporting(null);
      return;
    }
    // A cut that is already live needs nothing said in the thread — the Cuts
    // row is already marked live. Only a draft goes out to YouTube.
    if (!clip.posted) {
      await shipToYouTube(clip);
    }

    setExporting(null);
  }

  async function stopCurrentAction(syncRemote = true) {
    const activePublish = activePublishRef.current;
    stoppedActionRef.current = true;
    setActionStopped(true);
    setBusy(false);
    setRegeneratingMoments(false);
    setActionProgress(null);
    if (activePublish) {
      showStatus("Waiting to stop publishing.");
      void api.stopPublishJob(activePublish.serverId, { onNotice: setStatusText }).then((job) => {
        if (job.stage === "complete" && job.postId && job.postUrl) {
          setClips((previous) => previous.map((clip) => clip.id === activePublish.localId || clip.id === activePublish.serverId
            ? { ...clip, posted: true, postId: job.postId, postUrl: job.postUrl } : clip));
          setProjectStatus("posted");
          setProjectPostId(job.postId);
          setProjectPostUrl(job.postUrl);
          showStatus("This cut finished publishing before it could be stopped.");
        } else showStatus("Publishing stopped.");
      }).catch((error) => showStatus(taskFailureRef.current = errorText("Couldn't stop publishing", error)));
    }
    if (typeof window !== "undefined") {
      window.localStorage.setItem(stoppedActionKey(projectId), "1");
    }
    const targetProjectId = projectIdRef.current ?? projectId;
    if (syncRemote && targetProjectId) {
      const pausedPercent =
        analysisStatus && !analysisStatus.done && typeof analysisStatus.progress === "number"
          ? analysisStatus.progress
          : typeof actionProgress?.percent === "number"
            ? actionProgress.percent
            : remoteProgress?.percent ?? null;
      void api
        .updateProjectProgress(targetProjectId, {
          active: false,
          paused: true,
          status: "paused",
          kind: analysisStatus && !analysisStatus.done ? "analysis" : remoteProgress?.kind ?? "action",
          message: "Paused",
          percent: pausedPercent !== null && pausedPercent !== undefined ? Math.round(pausedPercent) : null,
          error: null,
        })
        .then((saved) => setRemoteProgress(saved))
        .catch(() => {});
    }
  }

  function clearStoppedAction() {
    stoppedActionRef.current = false;
    setActionStopped(false);
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(stoppedActionKey(projectId));
    }
  }

  async function resumeCurrentAction() {
    setStartMinimizedOnRestore(false);
    setResumedProject(false);
    clearStoppedAction();
    taskFailureRef.current = null;
    const targetProjectId = projectIdRef.current ?? projectId;
    if (targetProjectId) {
      void api
        .updateProjectProgress(targetProjectId, {
          active: Boolean(video?.id),
          paused: false,
          status: video?.id ? "running" : "idle",
          kind: remoteProgress?.kind ?? "analysis",
          message: video?.id ? "Resuming..." : "",
          percent: remoteProgress?.percent ?? null,
          error: null,
        })
        .then((saved) => setRemoteProgress(saved))
        .catch(() => {});
    }
    if (!video?.id) {
      setAnalysisStatus(null);
      showStatus("Upload was paused before finishing. Drop your video again to restart.");
      return;
    }

    try {
      const latest = await api.getAnalysisStatus(video.id).catch(() => null);
      if (latest && !latest.done) {
        setAnalysisStatus(latest);
        setBusy(true);
        try {
          const { foundMoments, latestStatus } = await pollMomentAnalysis(video.id);
          if (stoppedActionRef.current) return;
          setMoments(foundMoments);
          if (foundMoments.length > 0 && aiPermissionMode === "auto") {
            await autoApproveMoments(foundMoments);
          } else if (latestStatus) {
            setAnalysisStatus(latestStatus);
          }
        } finally {
          setBusy(false);
        }
        return;
      }

      const serverMoments = await api.listMoments(video.id).catch(() => []);
      if (serverMoments.length > 0) {
        setMoments(serverMoments);
        await resumeWork();
      } else {
        await reanalyzeTake();
      }
    } catch (err: unknown) {
      showStatus(taskFailureRef.current = errorText("Couldn't resume", err));
    }
  }

  const localTaskActive = Boolean(
    actionProgress || (analysisStatus && !analysisStatus.done) || busy || regeneratingMoments,
  );
  const localTaskMessage =
    analysisStatus && !analysisStatus.done
      ? analysisStatus.message || analysisStageLabel(analysisStatus.stage)
      : actionProgress?.label || statusText || "Working on your project...";
  const localTaskPercent =
    analysisStatus && !analysisStatus.done ? analysisStatus.progress : actionProgress?.percent;
  const localTaskError =
    taskFailureRef.current || (analysisStatus?.stage === "error" ? analysisStatus.message : null);

  // Push local workflow progress to the backend so other devices see the same state.
  useEffect(() => {
    const targetProjectId = projectIdRef.current ?? projectId;
    if (!targetProjectId) return;

    if (localTaskActive && !actionStopped) {
      localDriverRef.current = true;
      const pct =
        typeof localTaskPercent === "number" && Number.isFinite(localTaskPercent)
          ? Math.round(Math.max(0, Math.min(100, localTaskPercent)))
          : null;
      const kind =
        activePublishRef.current
          ? "publish"
          : analysisStatus && !analysisStatus.done
            ? "analysis"
            : "action";
      const sig = `run|${kind}|${localTaskMessage}|${pct ?? ""}`;
      const now = Date.now();
      const prev = lastProgressSyncRef.current;
      if (prev.sig === sig) return;
      if (prev.sig.startsWith("run|") && now - prev.at < 1200) return;
      lastProgressSyncRef.current = { sig, at: now };
      void api
        .updateProjectProgress(targetProjectId, {
          active: true,
          paused: false,
          status: "running",
          kind,
          message: localTaskMessage,
          percent: pct,
          error: null,
          clipId: activePublishRef.current?.serverId ?? null,
        })
        .catch(() => {});
    } else if (localDriverRef.current && !actionStopped) {
      localDriverRef.current = false;
      const hasError = Boolean(localTaskError);
      const sig = hasError ? `err|${localTaskError}` : "ok";
      lastProgressSyncRef.current = { sig, at: Date.now() };
      void api
        .updateProjectProgress(targetProjectId, {
          active: false,
          paused: false,
          status: hasError ? "error" : "success",
          kind: analysisStatus ? "analysis" : "action",
          message: hasError ? (localTaskError ?? "Something went wrong.") : "All set",
          percent: hasError ? null : 100,
          error: hasError ? localTaskError : null,
        })
        .catch(() => {});
    }
  }, [
    projectId,
    localTaskActive,
    localTaskMessage,
    localTaskPercent,
    localTaskError,
    actionStopped,
    analysisStatus,
  ]);

  // Poll project progress, video, moments, cuts, and chats so all devices stay synchronized in real time.
  useEffect(() => {
    const targetProjectId = projectIdRef.current ?? projectId;
    if (!targetProjectId) return;

    let cancelled = false;
    let timer = 0;

    const syncProjectContent = async (force = false) => {
      if (cancelled || localDriverRef.current || autoSaveInFlight.current) return;
      const now = Date.now();
      if (!force && now - lastContentSyncAtRef.current < 4000) return;
      lastContentSyncAtRef.current = now;

      const [refreshed, history] = await Promise.all([
        api.getProject(targetProjectId).catch(() => null),
        api.getMessages(targetProjectId).catch(() => null),
      ]);
      if (cancelled) return;

      if (history && openThread.current === targetProjectId) {
        const rows = history.filter((message) => !isUnpromptedChatLine(message));
        setMessages((prev) => mergeHistory(prev, rows));
      }

      if (refreshed) {
        const isNewer = (refreshed.updatedAt || 0) > lastSyncedUpdatedAtRef.current;
        if (isNewer || force) {
          lastSyncedUpdatedAtRef.current = Math.max(lastSyncedUpdatedAtRef.current, refreshed.updatedAt || 0);
          loadedProject.current = refreshed;
          if (refreshed.name) setProjectName(refreshed.name);
          if (refreshed.status) setProjectStatus(refreshed.status);
          if (refreshed.postUrl) setProjectPostUrl(refreshed.postUrl);
          if (refreshed.postId) setProjectPostId(refreshed.postId);
          if (refreshed.verdict) setProjectVerdict(refreshed.verdict);
          if (refreshed.views !== undefined && refreshed.views !== null) setProjectViews(refreshed.views);
          if (refreshed.takeSegments && refreshed.takeSegments.length > 0 && isNewer) {
            setTakeSegments(refreshed.takeSegments);
          }
          if (refreshed.effects?.captionTracks && isNewer) {
            setCaptionTracks(refreshed.effects.captionTracks);
          }
          if (refreshed.effects?.aiPermissionMode && isNewer) {
            setAiPermissionMode(refreshed.effects.aiPermissionMode);
          }
        }

        const vid = refreshed.videoId ?? video?.id ?? null;
        if (vid && (!video || video.id !== vid || sourceUnavailableRef.current)) {
          const restoredVideo = await api.getVideo(vid).catch(() => null);
          if (!cancelled && restoredVideo) {
            sourceUnavailableRef.current = false;
            setVideo(restoredVideo);
            setMediaUrl(api.videoFileUrl(vid));
          }
        }
        if (vid) {
          const [freshMoments, freshClips] = await Promise.all([
            api.listMoments(vid).catch(() => null),
            api.listClips(vid).catch(() => null),
          ]);
          if (!cancelled) {
            if (freshMoments) setMoments(freshMoments);
            if (freshClips) {
              setClips(freshClips);
              serverClipIds.current = new Set(freshClips.map((c) => c.id));
              setSelectedClipId((cur) => cur ?? freshClips[0]?.id ?? null);
            }
          }
        }
      }
    };

    const poll = async () => {
      if (cancelled) return;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        const prog = await api.getProjectProgress(targetProjectId).catch(() => null);
        if (!cancelled && prog) {
          if (prog.paused && localTaskActive && !stoppedActionRef.current) {
            void stopCurrentAction(false);
          }
          if (!localDriverRef.current) {
            setRemoteProgress(prog);
            if (prog.paused && !stoppedActionRef.current) {
              stoppedActionRef.current = true;
              setActionStopped(true);
            } else if (!prog.paused && prog.active && stoppedActionRef.current) {
              clearStoppedAction();
            }
            const finishedRemote = remoteWasActiveRef.current && !prog.active && !prog.paused;
            if (finishedRemote) {
              remoteWasActiveRef.current = false;
            }
            void syncProjectContent(finishedRemote);
          }
          remoteWasActiveRef.current = Boolean(prog.active);
        }
      }
      if (!cancelled) {
        const delay = localTaskActive || remoteWasActiveRef.current ? 2500 : 4500;
        timer = window.setTimeout(() => void poll(), delay);
      }
    };

    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        void syncProjectContent(true);
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);

    timer = window.setTimeout(() => void poll(), localTaskActive || remoteWasActiveRef.current ? 2500 : 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [projectId, localTaskActive, video?.id]);

  /* ---- Mind ---- */

  async function pollMomentAnalysis(videoId: string, cancelled = () => false) {
    let foundMoments: Moment[] = [];
    let latestStatus: AnalysisStatus | null = null;
    const startTime = Date.now();
    const shouldStop = () => stoppedActionRef.current || cancelled();
    const recovery = { onNotice: (notice: string | null) => { if (!cancelled()) setStatusText(notice); }, shouldStop };

    while (!shouldStop()) {
      await sleep(1000);
      const status = await api.getAnalysisStatus(videoId, recovery);
      if (status) {
        latestStatus = status;
        setAnalysisStatus(status);
      }
      foundMoments = await api.listMoments(videoId, recovery);
      if (foundMoments && foundMoments.length > 0) {
        latestStatus = completedAnalysisStatus(videoId, foundMoments.length);
        setAnalysisStatus(latestStatus);
        break;
      }
      if (status?.done) break;
      if (Date.now() - startTime >= 60_000) setStatusText("This is taking longer than usual.");
    }
    if (latestStatus?.done) setStatusText(null);

    return { foundMoments, latestStatus };
  }

  // After a refresh, reconnect the visible loader to the backend analysis job.
  // If auto approve is on and the user has not stopped the action, continue the
  // same pipeline when moments arrive.
  useEffect(() => {
    if (!video?.id || !analysisStatus || analysisStatus.done || actionStopped) return;
    if (rejoinAnalysisRef.current === video.id) return;
    rejoinAnalysisRef.current = video.id;
    let cancelled = false;
    void (async () => {
      const { foundMoments, latestStatus } = await pollMomentAnalysis(video.id, () => cancelled);
      if (cancelled || stoppedActionRef.current) return;
      if (foundMoments.length > 0) {
        setMoments(foundMoments);
        if (aiPermissionMode === "auto") {
          await autoApproveMoments(foundMoments);
        }
      } else if (latestStatus) {
        setAnalysisStatus(latestStatus);
      }
      rejoinAnalysisRef.current = null;
    })().catch((error: unknown) => {
      if (cancelled || stoppedActionRef.current) return;
      rejoinAnalysisRef.current = null;
      setStatusText(errorText("Couldn't resume", error));
    });
    return () => {
      cancelled = true;
      rejoinAnalysisRef.current = null;
    };
  }, [analysisStatus?.videoId, actionStopped, aiPermissionMode, video?.id]);
  async function regenerateMomentsFromChat(text: string) {
    const targetId = projectIdRef.current ?? threadId;
    await api.saveEditorEvent(targetId, text, "you").catch(() => null);

    if (!video?.id) {
      pushMind("I can do that, but I need a video in the editor first. Upload your take, then I'll rescan it for stronger moments.");
      return;
    }

    clearStoppedAction();
    setTool("mind");
    taskFailureRef.current = null;
    setBusy(true);
    setRegeneratingMoments(true);
    setMoments([]);
    setAnalysisStatus({
      videoId: video.id,
      stage: "queued",
      message: "Regenerating moments from the video.",
      updatedAt: Date.now(),
      done: false,
    });

    try {
      const started = await api.retryAnalysis(video.id);
      setAnalysisStatus(started);
      // No hardcoded progress here: the polled analysisStatus.stage now drives
      // the bar, so it tracks the backend's real stage instead of a fixed guess.
      const { foundMoments, latestStatus } = await pollMomentAnalysis(video.id);
      if (stoppedActionRef.current) return;
      setMoments(foundMoments);

      if (foundMoments.length > 0) {
        if (aiPermissionMode === "auto") {
          pushMind(
            `Done. I regenerated ${foundMoments.length} moment${
              foundMoments.length === 1 ? "" : "s"
            } and replaced the old set.`,
          );
          setActionProgress({ label: "Creating cuts from the regenerated moments", percent: 60 });
          await autoApproveMoments(foundMoments);
        } else {
          pushMind(
            `Done. I regenerated ${foundMoments.length} moment${
              foundMoments.length === 1 ? "" : "s"
            } and replaced the old set.`,
          );
        }
      } else {
        const finalStatus =
          latestStatus?.done
            ? latestStatus
            : await api.getAnalysisStatus(video.id).catch(() => null);
        if (finalStatus) setAnalysisStatus(finalStatus);
        if (finalStatus?.stage === "error" || finalStatus?.errorType) {
          showStatus(finalStatus.message);
        } else {
          pushMind(
            finalStatus?.message ??
              "I regenerated the video, but no strong standalone moments were found.",
          );
        }
      }
    } catch (err: any) {
      const failure = analysisFailure("Regeneration failed", err);
      setAnalysisStatus({
        videoId: video.id,
        stage: "error",
        ...failure,
        updatedAt: Date.now(),
        done: true,
      });
      showStatus(failure.message);
    } finally {
      setBusy(false);
      setRegeneratingMoments(false);
      setActionProgress(null); // never leave a finished bar on screen
    }
  }

  // Load the thread of whichever project is open, and drop the previous one.
  //
  // Merging across a change of project was the leak: opening project B after A
  // left A's conversation on screen and appended B's underneath it, because the
  // merge only ever added. Within one project the merge stays — see mergeHistory
  // — but a change of project (another one from History, a re-cut, Reset) starts
  // from the server's copy and nothing else, which for a new project is an empty
  // screen.
  useEffect(() => {
    if (!projectId) {
      // Nothing has been uploaded, so no project exists and there is no thread
      // to read. Showing the pre-project thread here is what used to put a
      // previous session's chat in front of a brand-new project.
      openThread.current = null;
      setMessages([]);
      return;
    }
    let cancelled = false;
    const sameThread = openThread.current === projectId;
    openThread.current = projectId;
    if (!sameThread) setMessages([]);
    api
      .getMessages(projectId, {
        onNotice: (notice) => { if (!cancelled) setStatusText(notice); },
        shouldStop: () => cancelled,
      })
      .then((history) => {
        if (cancelled || openThread.current !== projectId) return;
        const rows = (history ?? []).filter((message) => !isUnpromptedChatLine(message));
        setMessages((prev) => mergeHistory(prev, rows));
      })
      .catch((error) => {
        if (!cancelled) showStatus(errorText("Couldn't load chat history", error));
      });
    return () => { cancelled = true; };
  }, [projectId]);

  async function runAiEditorAction(commandText: string, opts: { captions?: boolean; publish?: boolean } = {}) {
    const targetId = projectIdRef.current ?? threadId;
    await api.saveEditorEvent(targetId, commandText, "you").catch(() => null);

    if (!video?.id && !clips.length) {
      pushMind("I'm with you. Drop a video into the editor first, then I can find the moments that hit, turn them into cuts, add captions, and publish when you're ready.");
      return;
    }

    clearStoppedAction();
    setTool("cuts");
    taskFailureRef.current = null;
    setBusy(true);
    try {
      let workingMoments = moments;
      let workingClips = clips;

      if (video?.id) {
        const [freshMoments, freshClips, status] = await Promise.all([
          api.listMoments(video.id).catch(() => workingMoments),
          api.listClips(video.id).catch(() => workingClips),
          api.getAnalysisStatus(video.id).catch(() => null),
        ]);
        workingMoments = freshMoments;
        workingClips = freshClips;
        setMoments(workingMoments);
        setClips(workingClips);
        serverClipIds.current = new Set(workingClips.map((clip) => clip.id));
        if (status) setAnalysisStatus(status);
      }

      if (video?.id && workingMoments.length === 0) {
        // Immediate feedback for the moment before the first status poll lands;
        // from the next poll on, the live analysis stage drives the bar.
        setActionProgress({ label: "Finding standout moments", percent: 22 });
        pushMind("Finding the strongest moments in this take now...");
        const started = await api.retryAnalysis(video.id);
        setAnalysisStatus(started);
        const result = await pollMomentAnalysis(video.id);
        if (stoppedActionRef.current) return;
        workingMoments = result.foundMoments;
        setMoments(workingMoments);
      }

      const existingMomentIds = new Set(workingClips.map((clip) => clip.momentId));
      const missingAccepted = workingMoments.filter(
        (moment) => moment.status === "accepted" && !existingMomentIds.has(moment.id),
      );
      const pending = workingMoments.filter((moment) => moment.status === "pending");
      // Strongest beat first: auto-mode should create one best cut, not a batch.
      const toAccept = rankMoments([...missingAccepted, ...pending]).slice(0, 1);

      if (toAccept.length > 0) {
        setActionProgress({ label: "Preparing the best moment", percent: 48 });
        pushMind("Loading the best moment into the timeline now.");
        const accepted: Moment[] = [];
        for (const moment of toAccept) {
          if (stoppedActionRef.current) return;
          try {
            const updated = await api.decideMoment(moment.id, "accept");
            accepted.push(updated);
          } catch (err: any) {
            showStatus(taskFailureRef.current = errorText(`Could not create a cut for "${moment.label}"`, err));
            continue;
          }
          if (video?.id) {
            workingClips = await api.listClips(video.id).catch(() => workingClips);
            setClips(workingClips);
            serverClipIds.current = new Set(workingClips.map((clip) => clip.id));
          }
        }
        const selectedIds = new Set(toAccept.map((moment) => moment.id));
        const skipped: Moment[] = [];
        for (const moment of pending) {
          if (selectedIds.has(moment.id)) continue;
          if (stoppedActionRef.current) return;
          try {
            skipped.push(await api.decideMoment(moment.id, "reject"));
          } catch {
            // A skipped weaker beat is not blocking; leave it pending if the API hiccups.
          }
        }
        const decided = [...accepted, ...skipped];
        if (decided.length > 0) {
          setMoments((prev) =>
            prev.map((moment) => decided.find((item) => item.id === moment.id) ?? moment),
          );
          workingMoments = workingMoments.map(
            (moment) => decided.find((item) => item.id === moment.id) ?? moment,
          );
        }
      }

      if (video?.id) {
        workingClips = await api.listClips(video.id).catch(() => workingClips);
        setClips(workingClips);
        serverClipIds.current = new Set(workingClips.map((clip) => clip.id));
      }

      const bestClip = pickBestClip(workingClips, workingMoments) ?? exportClip;

      if (!bestClip) {
        pushMind("No cuts are ready yet. If moments are still analyzing, wait for the status to finish, then use /cuts again.");
        return;
      }

      setSelectedClipId(bestClip.id);

      // Captions only when they were actually asked for. Publishing used to imply
      // them, which dropped a subtitle layer onto the timeline nobody requested.
      if (opts.captions) {
        setActionProgress({ label: "Adding captions", percent: 84 });
        await generateCaptionTrackForRange({
          clipId: bestClip.id,
          title: bestClip.title,
          caption: bestClip.caption,
          start: bestClip.start,
          end: bestClip.end,
          language: "en",
        });
      }

      if (opts.publish) {
        if (workingClips.some((clip) => clip.posted) || publishingClipIds.current.size > 0) {
          pushMind("The best cut for this take is already on YouTube (or going out now), so I won't post a second one. To post another cut, select it and say “publish it”.");
          return;
        }
        await shipToYouTube(bestClip);
      } else {
        pushMind(
          opts.captions
            ? `Created the best cut and added captions for "${bestClip.title}".`
            : `Created ${workingClips.length} cut${workingClips.length === 1 ? "" : "s"}. Best cut selected: "${bestClip.title}".`,
        );
      }
    } catch (err: any) {
      showStatus(taskFailureRef.current = errorText("AI action failed", err));
    } finally {
      setBusy(false);
      setActionProgress(null); // never leave a finished bar on screen
    }
  }

  async function createCutFromChat(commandText: string, range: { start: number; end: number }) {
    const targetId = projectIdRef.current ?? threadId;
    await api.saveEditorEvent(targetId, commandText, "you").catch(() => null);

    if (!video?.id) {
      pushMind("I can make that cut once there's a video on the timeline. Upload the take first, then give me the range again.");
      return;
    }

    const maxEnd = mediaDuration || video.duration || takeOut || range.end;
    const start = Math.max(0, Math.min(range.start, maxEnd));
    const end = Math.max(start + 0.1, Math.min(range.end, maxEnd));
    if (end <= start + 0.1) {
      pushMind("That cut range is too short. Try something like /cut 0:12 to 0:25.");
      return;
    }

    taskFailureRef.current = null;
    setBusy(true);
    try {
      const title = `Cut ${formatTime(start)}-${formatTime(end)}`;
      setActionProgress({ label: `Creating ${title}`, percent: 55 });
      const created = await api.createClip({
        videoId: video.id,
        start,
        end,
        title,
        label: title,
      });
      serverClipIds.current.add(created.id);
      commit([...clips, created]);
      setSelectedClipId(created.id);
      setTool("cuts");
      setActionProgress({ label: "Cut created", percent: 100 });
      pushMind(`Created "${created.title}" from ${formatTime(start)} to ${formatTime(end)}.`);
    } catch (err: any) {
      showStatus(taskFailureRef.current = errorText("Could not create that cut", err));
    } finally {
      setBusy(false);
      // Clear the bar when the work ends. Nothing cleared it before, so a stale
      // "Cut created 100%" sat in the chat forever, contradicting the real state.
      setActionProgress(null);
    }
  }

  async function publishSelectedFromChat(commandText: string) {
    const targetId = projectIdRef.current ?? threadId;
    await api.saveEditorEvent(targetId, commandText, "you").catch(() => null);
    // The selected cut only. exportClip falls back to "any draft", which is how
    // a manual "publish my cut" used to wander off and cut the strongest moments.
    const clip = clips.find((item) => item.id === selectedClipId) ?? null;
    if (!clip) {
      pendingSelectedPublish.current = commandText;
      pushMind(
        "Select the cut you want, then type \"done\" and I'll publish that exact cut.",
      );
      return;
    }
    pendingSelectedPublish.current = null;
    if (clip.posted) {
      pushMind(`“${clip.title}” is already on YouTube. I won't post it again.`);
      return;
    }
    taskFailureRef.current = null;
    setBusy(true);
    setTool("cuts");
    try {
      if (asksForCaptions(commandText)) {
        setActionProgress({
          label: `Adding captions to “${clip.title}”`,
          percent: 18,
        });
        await generateCaptionTrackForRange({
          clipId: clip.id,
          title: clip.title,
          caption: clip.caption,
          start: clip.start,
          end: clip.end,
          language: "en",
        });
      }
      await shipToYouTube(clip);
    } finally {
      setBusy(false);
      setActionProgress(null);
    }
  }

  async function captionSelectedFromChat(commandText: string) {
    const targetId = projectIdRef.current ?? threadId;
    await api.saveEditorEvent(targetId, commandText, "you").catch(() => null);
    const clip = clips.find((item) => item.id === selectedClipId) ?? null;
    if (!clip) {
      pushMind("Select a cut first. In manual mode I'll caption that cut only.");
      return;
    }
    pushMind(`Adding captions to "${clip.title}" - the cut you selected.`);
    taskFailureRef.current = null;
    setBusy(true);
    setTool("caption");
    try {
      setActionProgress({
        label: `Adding captions to "${clip.title}"`,
        percent: 48,
      });
      await generateCaptionTrackForRange({
        clipId: clip.id,
        title: clip.title,
        caption: clip.caption,
        start: clip.start,
        end: clip.end,
        language: "en",
      });
      setActionProgress({
        label: `Captions added to "${clip.title}"`,
        percent: 100,
      });
      await sleep(1200);
    } finally {
      setBusy(false);
      setActionProgress(null);
    }
  }

  /**
   * Pick up work an interruption cut short, starting from the server's state.
   *
   * Reading the screen's own lists would be the wrong start: the interruption is
   * exactly what left the two out of step. A request that died mid-accept leaves
   * the UI holding whatever it had optimistically, while the server knows
   * precisely which moments were already decided. So this re-reads both lists
   * first, then continues at the furthest stage that was actually reached, and
   * narrates each stage to the progress loader rather than to the chat.
   *
   * That makes resuming repeatable: every attempt reads the recorded state fresh,
   * so an interrupted run picks up at the next undecided moment and already-cut
   * work is never redone.
   */
  async function resumeWork() {
    if (!video?.id) {
      pushMind("There is nothing to resume yet. Upload a take first.");
      return;
    }

    // Deliberately not chatBusy: that flag exists to put "Thinking..." above the
    // composer, and nothing here is thinking — the progress loader below is the
    // honest report, and chatBusy does not gate the input anyway.
    taskFailureRef.current = null;
    try {
      const [serverMoments, serverClips] = await Promise.all([
        api.listMoments(video.id),
        api.listClips(video.id),
      ]);
      setMoments(serverMoments);
      setClips(serverClips);
      serverClipIds.current = new Set(serverClips.map((clip) => clip.id));

      // Stage 1 — the run died while moments were still being decided, so the
      // cut and publish steps after it never started.
      const undecided = rankMoments(
        serverMoments.filter((moment) => moment.status === "pending"),
      );
      if (undecided.length) {
        setTool("moments");
        if (aiPermissionMode === "auto") {
          setBusy(true);
          setActionProgress({
            label: `Resuming ${undecided.length} undecided moment${
              undecided.length === 1 ? "" : "s"
            }`,
            percent: 40,
          });
          await autoApproveMoments(serverMoments);
        } else {
          pushMind(
            `Picked up where it stopped: ${undecided.length} moment${
              undecided.length === 1 ? " is" : "s are"
            } still waiting on Keep or Skip. Auto approve is off, so they need your call.`,
          );
        }
        return;
      }

      // Stage 2 - every moment was decided, but no cut reached YouTube yet.
      const hasPostedClip = serverClips.some((clip) => clip.posted);
      const drafts = hasPostedClip ? [] : serverClips.filter((clip) => !clip.posted);
      const best = pickBestClip(serverClips, serverMoments);
      if (best && drafts.length) {
        setTool("cuts");
        setSelectedClipId(best.id);
        if (aiPermissionMode === "auto") {
          if (publishingClipIds.current.size > 0) return;
          setBusy(true);
          await shipToYouTube(best);
        } else {
          pushMind(
            `Picked up where it stopped: “${best.title}” is cut and ready${
              drafts.length > 1 ? `, along with ${drafts.length - 1} more` : ""
            }. Auto approve is off, so nothing published itself. Say “post it” when you want it up.`,
          );
        }
        return;
      }

      // Stage 3 - nothing was in flight. Do not trigger the task progress popup
      // or add a chat bubble after a finished publish or a no-op resume.
      setTool("cuts");
      return;
    } catch (err: any) {
      // The state read is idempotent, so saying "resume" again simply carries on
      // from wherever this attempt got to.
      showStatus(taskFailureRef.current = errorText("Couldn't resume", err));
    } finally {
      setBusy(false);
      setActionProgress(null); // never leave a finished bar on screen
    }
  }

  useEffect(() => {
    if (!video?.id || !analysisStatus?.done || actionStopped) return;
    let cancelled = false;
    void (async () => {
      const [serverMoments, serverClips] = await Promise.all([
        api.listMoments(video.id).catch(() => null),
        api.listClips(video.id).catch(() => null),
      ]);
      if (cancelled) return;
      if (serverMoments) setMoments(serverMoments);
      if (serverClips) {
        setClips(serverClips);
        serverClipIds.current = new Set(serverClips.map((clip) => clip.id));
        setSelectedClipId((current) => current ?? serverClips[0]?.id ?? null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [video?.id, analysisStatus?.done, analysisStatus?.updatedAt, actionStopped]);

  useEffect(() => {
    if (!video?.id || aiPermissionMode !== "auto" || busy || actionStopped) return;
    const clipMomentIds = new Set(clips.map((clip) => clip.momentId));
    const pending = moments.filter((moment) => moment.status === "pending");
    const uncutAccepted = moments.filter(
      (moment) => moment.status === "accepted" && !clipMomentIds.has(moment.id),
    );
    const hasPostedClip = clips.some((clip) => clip.posted);
    const drafts = hasPostedClip ? [] : clips.filter((clip) => !clip.posted);
    if (!pending.length && !uncutAccepted.length && !drafts.length) return;

    const key = [
      video.id,
      pending.map((moment) => moment.id).join(","),
      uncutAccepted.map((moment) => moment.id).join(","),
      drafts.map((clip) => clip.id).join(","),
    ].join("|");
    if (autoResumeRef.current === key) return;
    autoResumeRef.current = key;
    void resumeWork();
  }, [video?.id, aiPermissionMode, busy, actionStopped, moments, clips]);
  async function handleSend(text: string) {
    setStartMinimizedOnRestore(false);
    setResumedProject(false);
    let targetId = projectIdRef.current;
    if (!targetId) {
      setChatBusy(true);
      try {
        targetId = await ensureProject();
      } finally {
        setChatBusy(false);
      }
      if (!targetId) {
        showStatus("Couldn't save this project. Try sending your message again.");
        return;
      }
    }
    setStatusText(null);
    setPrompt("");
    setMessages((prev) => [...prev, youMessage(text)]);

    const permissionCommand = parsePermissionCommand(text);
    if (permissionCommand) {
      await api.saveEditorEvent(targetId, text, "you").catch(() => null);
      if (permissionCommand === "help") {
        pushMind(
          "Permission commands:\n\n/permissions auto\n/permissions manual\n\nCurrent mode: " +
            (aiPermissionMode === "auto" ? "Auto approve" : "Ask every time"),
        );
      } else {
        await setPermissionMode(permissionCommand, true);
      }
      return;
    }

    if (isResumePrompt(text)) {
      // Handled by the editor, not the Mind — see resumeWork. The ask is still
      // recorded so the thread reads the way the creator typed it.
      await api.saveEditorEvent(targetId, text, "you").catch(() => null);
      await resumeWork();
      return;
    }

    if (isMomentRegenerationPrompt(text)) {
      await regenerateMomentsFromChat(text);
      return;
    }

    if (pendingSelectedPublish.current && isDonePrompt(text)) {
      const pending = pendingSelectedPublish.current;
      pendingSelectedPublish.current = null;
      await publishSelectedFromChat(pending);
      return;
    }
    if (isPleaseFollowup(text)) {
      const selected = clips.find((item) => item.id === selectedClipId) ?? null;
      if (selected?.posted) {
        const link = selected.postUrl ? ` Watch it here: ${selected.postUrl}` : "";
        pushMind(`"${selected.title}" is already on YouTube.${link}`);
        return;
      }
      if (selected) {
        await publishSelectedFromChat("publish the selected cut to YouTube");
        return;
      }
    }
    if (pendingManualConfirm.current) {
      const pending = pendingManualConfirm.current;
      if (isYes(text)) {
        pendingManualConfirm.current = null;
        await runAiEditorAction(pending, {
          captions: asksForCaptions(pending),
          publish: true,
        });
        return;
      }
      if (isNo(text)) {
        pendingManualConfirm.current = null;
        const selected = clips.find((item) => item.id === selectedClipId);
        pushMind(
          selected
            ? `Okay. I won't pick moments. Say “publish it” when you want “${selected.title}” on YouTube.`
            : "Okay. I won't pick moments.",
        );
        return;
      }
      pendingManualConfirm.current = null;
    }

    const manual = aiPermissionMode !== "auto";

    // Manual mode does the sentence the creator typed, and asks before it
    // borrows the auto-approve pipeline (pick moments, cut the best, publish).
    if (manual && isPublishPrompt(text) && asksToBuildBeforePosting(text)) {
      pendingManualConfirm.current = text;
      await api.saveEditorEvent(targetId, text, "you").catch(() => null);
      const selected = clips.find((item) => item.id === selectedClipId);
      pushMind(
        selected
          ? `Picking moments and publishing one is auto approve. Reply “yes” to do that, or “no”. To post only the cut you selected, say “publish it” and I’ll put “${selected.title}” on YouTube.`
          : "Picking moments and publishing one is auto approve. You're in manual mode, so reply “yes” to do that, or select a cut and tell me to publish it.",
      );
      return;
    }

    if (manual && isPublishPrompt(text)) {
      await publishSelectedFromChat(text);
      return;
    }

    if (manual && isCaptionPrompt(text)) {
      await captionSelectedFromChat(text);
      return;
    }

    if (!manual && wantsFullAutoPost(text)) {
      // Captions come from the message, not from the fact that this is a post.
      await runAiEditorAction(text, { captions: asksForCaptions(text), publish: true });
      return;
    }

    if (isCaptionPrompt(text)) {
      await runAiEditorAction(text, { captions: true });
      return;
    }

    if (isCreateMomentsPrompt(text) || isStartWorkPrompt(text)) {
      await runAiEditorAction(text, { captions: asksForCaptions(text) });
      return;
    }

    const cutCommand = parseCutCommand(text);
    if (cutCommand) {
      await createCutFromChat(text, cutCommand);
      return;
    }

    if (isPublishPrompt(text)) {
      await publishSelectedFromChat(text);
      return;
    }

    setChatBusy(true);

    try {
      const reply = await api.sendMessage(targetId, text);
      setMessages((prev) => [...prev, reply]);
    } catch (err: any) {
      showStatus(taskFailureRef.current = errorText("Failed to reach Encore Mind", err));
    } finally {
      setChatBusy(false);
    }
  }
  /* ---- Transport ---- */

  // On-timeline length equals the real media time: once the file's metadata is
  // in we trust the media clock; before that we fall back to the take's own
  // stored duration so the beats still lay out.
  const duration = mediaDuration > 0 ? mediaDuration : video?.duration ?? 0;

  // Active timeline duration: spans exactly the trimmed active media so the timeline
  // ruler never includes the untrimmed portion!
  const activeTimelineDuration = useMemo(() => {
    if (takeSegments && takeSegments.length > 0) {
      return Math.max(
        takeSegments.reduce((acc, s) => Math.max(acc, s.end), 0),
        0.1,
      );
    }
    if (takeOut > 0) {
      return Math.max(takeOut - takeIn, 0.1);
    }
    return duration;
  }, [takeSegments, takeIn, takeOut, duration]);

  const seek = useCallback(
    (timelineSeconds: number) => {
      const el = mediaRef.current;
      const bounded = Math.max(0, Math.min(timelineSeconds, activeTimelineDuration));
      setTime(bounded);
      if (el && mediaDuration > 0) {
        const srcTime = timelineToSourceTime(
          bounded,
          takeSegments,
          takeIn,
          takeOut,
          mediaDuration,
        );
        el.currentTime = Math.min(Math.max(0, srcTime), mediaDuration);
      }
    },
    [activeTimelineDuration, takeSegments, takeIn, takeOut, mediaDuration],
  );

  const togglePlay = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (el.paused) {
      if (time >= activeTimelineDuration - 0.05 || time < 0) {
        const startSrc = timelineToSourceTime(0, takeSegments, takeIn, takeOut, mediaDuration);
        el.currentTime = startSrc;
        setTime(0);
      } else {
        const curSrc = timelineToSourceTime(time, takeSegments, takeIn, takeOut, mediaDuration);
        if (Math.abs(el.currentTime - curSrc) > 0.08) {
          el.currentTime = curSrc;
        }
      }
      void el.play();
    } else {
      el.pause();
    }
  }, [time, activeTimelineDuration, takeSegments, takeIn, takeOut, mediaDuration]);

  function toggleFullscreen() {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    void monitorRef.current?.requestFullscreen?.();
  }

  // Keyboard shortcuts — kept in a ref so the single mount-time listener always
  // sees the latest state without re-binding on every render. Text fields and
  // native controls keep their own key behaviour.
  const kbRef = useRef({
    split: () => {},
    del: () => {},
    dup: () => {},
    copy: () => {},
    cut: () => {},
    paste: () => {},
    undo: () => {},
    redo: () => {},
    play: () => {},
  });
  kbRef.current = {
    split: () => {
      if (clips.length === 0) handleSplit();
    },
    del: () => {
      deleteSelected();
    },
    dup: () => {
      if (selectedClipId) duplicateClip(selectedClipId);
    },
    copy: () => {
      if (selectedClipId) copyClip(selectedClipId);
    },
    cut: () => {
      if (selectedClipId) cutClip(selectedClipId);
    },
    paste: () => pasteAfter(selectedClipId),
    undo,
    redo,
    play: togglePlay,
  };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return;
      const el = event.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.isContentEditable);
      const onControl =
        !!el &&
        (el.tagName === "BUTTON" ||
          el.tagName === "A" ||
          el.tagName === "SELECT" ||
          el.getAttribute("role") === "slider");
      const mod = event.ctrlKey || event.metaKey;
      const k = event.key.toLowerCase();

      if (mod) {
        if (k === "b") {
          event.preventDefault();
          kbRef.current.split();
        } else if (k === "d") {
          event.preventDefault();
          kbRef.current.dup();
        } else if (k === "c" && !typing) {
          kbRef.current.copy();
        } else if (k === "x" && !typing) {
          kbRef.current.cut();
        } else if (k === "v" && !typing) {
          kbRef.current.paste();
        } else if (k === "z" && !event.shiftKey && !typing) {
          event.preventDefault();
          kbRef.current.undo();
        } else if (((k === "z" && event.shiftKey) || k === "y") && !typing) {
          event.preventDefault();
          kbRef.current.redo();
        }
        return;
      }

      if (typing) return;
      if (event.key === " " || event.code === "Space") {
        if (onControl) return;
        event.preventDefault();
        kbRef.current.play();
      } else if (event.key === "Delete" || event.key === "Backspace") {
        if (onControl) return;
        event.preventDefault();
        kbRef.current.del();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const menuClip = menu ? clips.find((c) => c.id === menu.clipId) : null;
  const aspectMeta = ASPECTS.find((item) => item.id === aspect) ?? ASPECTS[0];
  const hasTake = Boolean(mediaUrl || video || takeSegments.length > 0);

  /** The creator's own pick. Recorded so no later import overrides it. */
  function chooseAspect(next: string) {
    aspectChosen.current = true;
    setAspect(next);
  }

  function cycleAspect() {
    const index = ASPECTS.findIndex((item) => item.id === aspect);
    const next = ASPECTS[(index + 1) % ASPECTS.length] ?? ASPECTS[0];
    chooseAspect(next.id);
  }

  return (
    <main className={panelOpen ? "cutroom" : "cutroom is-panel-closed"}>
      <header className="cut__top">
        <button type="button" className="cut__home" aria-label="Back to Home" title="Back to Home" onClick={requestLeaveProject}>
          <ArrowLeft aria-hidden="true" />
        </button>
        <div className="cut__slate">
          {renaming ? (
            <input
              className="cut__project-input"
              value={projectName}
              autoFocus
              aria-label="Project name"
              onChange={(event) => setProjectName(event.target.value)}
              onBlur={(event) => {
                const name = event.currentTarget.value.trim() || "Untitled";
                setProjectName(name);
                setRenaming(false);
                if (projectIdRef.current) {
                  void api.updateProject(projectIdRef.current, { name }).catch(() => null);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
                if (event.key === "Escape") {
                  setRenaming(false);
                }
              }}
            />
          ) : (
            <div className="cut__slate-name">
              <button
                type="button"
                className="cut__project"
                title="Rename project"
                onClick={() => setRenaming(true)}
              >
                {projectName}
              </button>
              <button
                type="button"
                className="cut__rename"
                aria-label="Rename project"
                title="Rename project"
                onClick={() => setRenaming(true)}
              >
                <Pencil aria-hidden="true" />
              </button>
            </div>
          )}
          <span
            className="cut__autosave"
            style={{
              fontSize: "0.72rem",
              color:
                saveStatus === "saving"
                  ? "#eab308"
                  : saveStatus === "saved"
                    ? "#22c55e"
                    : "#64748b",
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              marginLeft: "8px",
              fontWeight: 500,
              opacity: saveStatus === "idle" ? 0.4 : 1,
              transition: "opacity 0.2s, color 0.2s",
            }}
            title={
              saveStatus === "saving"
                ? "Saving edits to history..."
                : "All options and edits saved to history"
            }
          >
            <span
              style={{
                width: "6px",
                height: "6px",
                borderRadius: "50%",
                background:
                  saveStatus === "saving"
                    ? "#eab308"
                    : saveStatus === "saved"
                      ? "#22c55e"
                      : "#64748b",
                display: "inline-block",
              }}
            />
            {saveStatus === "saving"
              ? "Auto-saving..."
              : saveStatus === "saved"
                ? "Saved"
                : "Auto-save"}
          </span>
        </div>

        <label className="cut__aspect">
          <select
            value={aspect}
            aria-label="Aspect ratio"
            onChange={(event) => chooseAspect(event.target.value)}
          >
            {ASPECTS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <span className="cut__top-fill" aria-hidden="true" />

        <EditorActions
          disabled={!exportClip}
          pending={exporting}
          shared={!!exportClip?.posted}
          onExport={() => handleExport("device")}
          onShare={() => handleExport("youtube")}
        />
      </header>

      <ToolRail
        tool={tool}
        counts={{
          moments: moments.filter((m) => m.status === "pending").length,
          cuts: clips.length,
        }}
        onTool={setTool}
        progress={(
          <TaskProgressTracker
            active={localTaskActive || Boolean(remoteProgress?.active)}
            stopped={actionStopped || Boolean(remoteProgress?.paused)}
            paused={actionStopped || Boolean(remoteProgress?.paused)}
            analysisRunning={Boolean((analysisStatus && !analysisStatus.done) || remoteProgress?.kind === "analysis")}
            analysisError={analysisStatus?.stage === "error" ? analysisStatus.message : remoteProgress?.error ?? null}
            error={taskFailureRef.current || (remoteProgress?.status === "error" ? remoteProgress.error ?? remoteProgress.message : null)}
            resetKey={projectToOpen ?? projectId ?? "new"}
            hideOnComplete={resumedProject}
            modalContainer={monitorEl}
            startMinimized={startMinimizedOnRestore}
            message={localTaskActive
              ? localTaskMessage
              : remoteProgress?.message || statusText || "Working on your project..."}
            percent={localTaskActive
              ? localTaskPercent
              : typeof remoteProgress?.percent === "number"
                ? remoteProgress.percent
                : undefined}
            onStop={() => void stopCurrentAction()}
            onPause={() => void stopCurrentAction()}
            onResume={() => void resumeCurrentAction()}
          />
        )}
      />

      <ToolPanel
        tool={tool}
        video={video}
        busy={busy}
        analysisStatus={actionStopped ? null : analysisStatus}
        moments={moments}
        clips={clips}
        messages={messages.filter((message) => !isUnpromptedChatLine(message))}
        chatBusy={chatBusy}
        statusText={statusText}
        regeneratingMoments={regeneratingMoments}
        actionProgress={actionProgress}
        takeShapeLabel={takeShapeLabel}
        selectedClipId={selectedClipId}
        captionTracks={captionTracks}
        fontChoices={fontChoices}
        mediaUrl={mediaUrl}
        prompt={prompt}
        onPrompt={setPrompt}
        onSend={handleSend}
        onReset={handleReset}
        onPickClip={handlePickClip}
        onClipChange={handleClipChange}
        onRemoveHashtag={handleRemoveHashtag}
        onGenerateCaptions={handleGenerateCaptions}
        onCaptionTrackChange={handleCaptionTrackChange}
        onLoadInstalledFonts={loadInstalledFonts}
        onClipContext={openMenu}
        onSeek={seek}
        onDecideMoment={handleDecideMoment}
        onToolChange={setTool}
        onReanalyze={() => void reanalyzeTake()}
        onStopAction={() => void stopCurrentAction()}
      />

      <section className="cut__stage" aria-label="Preview and timeline" ref={stageRef}>
        <div
          className="cut__monitor"
          ref={(node) => {
            monitorRef.current = node;
            setMonitorEl((prev) => (prev === node ? prev : node));
          }}
          onContextMenu={(event) => {
            if (!video) return;
            event.preventDefault();
            openTakeMenu(selectedTakeId, event.clientX, event.clientY);
          }}
        >
          <div
            className="cut__frame"
            style={{ "--ar": aspectMeta.n } as CSSProperties}
            onClick={(event) => {
              if ((event.target as HTMLElement).closest(".cut__empty-hit")) return;
              if (mediaUrl) togglePlay();
            }}
            title={mediaUrl ? (playing ? "Pause preview" : "Play preview") : undefined}
          >
            {mediaUrl ? (
              <video
                ref={mediaRef}
                src={mediaUrl}
                playsInline
                style={{
                  transform: `rotate(${previewRotate}deg) scaleX(${
                    previewFlip ? -1 : 1
                  })`,
                }}
                onLoadedMetadata={(event) => {
                  const el = event.currentTarget;
                  const dur = el.duration || 0;
                  setMediaDuration(dur);
                  const at = resumePlayhead.current;
                  if (at != null && at > 0 && dur > 0) {
                    const src = timelineToSourceTime(
                      at,
                      takeSegments,
                      takeIn,
                      takeOut,
                      dur,
                    );
                    el.currentTime = Math.min(Math.max(0, src), dur);
                    setTime(at);
                    resumePlayhead.current = null;
                  }
                }}
                onTimeUpdate={(event) => {
                  const el = event.currentTarget;
                  const srcCurrent = el.currentTime;
                  const t = sourceToTimelineTime(srcCurrent, takeSegments, takeIn);
                  setTime(t);

                  if (!el.paused && t >= activeTimelineDuration - 0.03) {
                    el.pause();
                    const endSrc = timelineToSourceTime(
                      activeTimelineDuration,
                      takeSegments,
                      takeIn,
                      takeOut,
                      mediaDuration,
                    );
                    el.currentTime = endSrc;
                    setTime(activeTimelineDuration);
                    setPlaying(false);
                  }
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onError={() => {
                  const element = mediaRef.current;
                  if (!mediaUrl || !element || mediaRecoveryRef.current === mediaUrl) return;
                  if (mediaRecoveryAttemptsRef.current.url !== mediaUrl) {
                    mediaRecoveryAttemptsRef.current = { url: mediaUrl, count: 0 };
                  }
                  mediaRecoveryAttemptsRef.current.count += 1;
                  if (element.error?.code === 4 && mediaRecoveryAttemptsRef.current.count > 2) {
                    showStatus("This video format cannot be played in your browser.");
                    return;
                  }
                  if (element.error?.code === 3) {
                    showStatus("This video format cannot be played in your browser.");
                    return;
                  }
                  const failedUrl = mediaUrl;
                  const playhead = element.currentTime;
                  mediaRecoveryRef.current = failedUrl;
                  void api.waitForMedia(failedUrl, {
                    onNotice: setStatusText,
                    shouldStop: () => mediaRef.current !== element || element.getAttribute("src") !== failedUrl,
                  }).then(() => {
                    element.addEventListener("loadedmetadata", () => {
                      if (Number.isFinite(playhead)) element.currentTime = playhead;
                    }, { once: true });
                    element.load();
                  }).catch((error) => {
                    const message = errorText("Playback failed", error);
                    if (message.includes("source video")) sourceUnavailableRef.current = true;
                    showStatus(message);
                  })
                    .finally(() => { mediaRecoveryRef.current = null; });
                }}
              />
            ) : (
              <div
                className={stageDrag ? "cut__empty is-drag" : "cut__empty"}
                onDragOver={(event) => {
                  event.preventDefault();
                  setStageDrag(true);
                }}
                onDragLeave={() => setStageDrag(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setStageDrag(false);
                  takeStageFile(event.dataTransfer.files?.[0]);
                }}
              >
                {projectName === "Opening…" || hasTake ? (
                  <div className="cut__empty-hit" aria-live="polite">
                    <strong>{projectName === "Opening…" ? "Opening project" : projectName}</strong>
                    <span className="cut__empty-sub">
                      {projectName === "Opening…" ? "Opening your project…" : "Loading your take…"}
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="cut__empty-hit"
                    onClick={() => stageFileRef.current?.click()}
                  >
                    <span className="cut__empty-orb" aria-hidden="true">
                      <Plus />
                    </span>
                    <strong>Import media</strong>
                    <span className="cut__empty-sub">
                      Drop a video or click to browse · Max {api.MAX_VIDEO_UPLOAD_MB} MB
                    </span>
                    {uploadNotice ? (
                      <span className="cut__empty-error" role="alert">
                        {uploadNotice}
                      </span>
                    ) : null}
                  </button>
                )}
                <input
                  ref={stageFileRef}
                  className="cut__empty-file"
                  type="file"
                  accept="video/*"
                  hidden
                  onChange={(event) => {
                    const picked = event.target.files?.[0];
                    event.target.value = "";
                    takeStageFile(picked);
                  }}
                />
              </div>
            )}
            {compareOn && mediaUrl ? (
              <span className="cut__compare" aria-hidden="true" />
            ) : null}
            {previewCaptionSegment ? (
              <span
                className="cut__caption-preview"
                style={{ fontFamily: previewCaptionTrack?.fontFamily ?? "Inter" }}
              >
                {previewCaptionSegment.words?.length ? (
                  previewCaptionSegment.words.map((word, index) => (
                    // The word being said is picked out in the accent colour —
                    // the highlight moves word by word, beat by beat. The space
                    // after each word stays outside the span so the line still
                    // breaks between words and the colour never sits on a gap.
                    <Fragment key={`${word.start}-${index}`}>
                      <span
                        className={
                          time >= word.start && time < word.end
                            ? "cut__caption-word is-spoken"
                            : "cut__caption-word"
                        }
                      >
                        {word.text}
                      </span>
                      {index < previewCaptionSegment.words!.length - 1 ? " " : ""}
                    </Fragment>
                  ))
                ) : (
                  previewCaptionSegment.text
                )}
              </span>
            ) : null}
          </div>

          {aiOn ? (
            <span className="cut__aibadge" aria-hidden="true">
              AI tools
            </span>
          ) : null}
        </div>

        <TransportBar
          time={time}
          duration={activeTimelineDuration}
          playing={playing}
          canEdit={!!video || !!mediaUrl || takeSegments.length > 0}
          canUndo={takePast.length > 0 || past.length > 0}
          canRedo={takeFuture.length > 0 || future.length > 0}
          mainTakeLocked={clips.length > 0}
          aiPermissionMode={aiPermissionMode}
          fullscreen={fullscreen}
          onEdit={onTransportEdit}
          onRewind={() => seek(Math.max(0, time - 5))}
          onTogglePlay={togglePlay}
          onForward={() => seek(Math.min(activeTimelineDuration, time + 5))}
          onAiPermissionMode={(mode) => {
            void setPermissionMode(mode, false);
          }}
          onToggleFullscreen={toggleFullscreen}
        />

        <Timeline
          duration={activeTimelineDuration}
          mediaDuration={mediaDuration > 0 ? mediaDuration : video?.duration ?? 0}
          time={time}
          takeName={hasTake && projectName !== "Opening…" ? projectName : null}
          takeIn={takeIn}
          takeOut={takeOut > 0 ? takeOut : duration}
          takeSegments={takeSegments}
          selectedTakeId={selectedTakeId}
          clips={clips}
          selectedClipId={selectedClipId}
          captionTracks={captionTracks}
          pxPerSecond={pxPerSecond}
          heightRem={timelineH}
          frames={frames}
          peaks={peaks}
          trimPulse={trimPulse}
          onSeek={seek}
          onPickClip={(id) => {
            handlePickClip(id);
            setSelection("clip");
            setTool("caption");
          }}
          onPickCaptionTrack={(id) => {
            setSelectedCaptionTrackId(id);
            setSelection("caption");
            setTool("caption");
          }}
          onPickTakeSegment={(id) => {
            setSelectedTakeId(id);
            setSelection("take");
            setTool("take");
          }}
          onClipContextMenu={openMenu}
          onTakeContextMenu={openTakeMenu}
          onTakeTrim={handleTakeTrim}
          onTakeSegmentMove={handleTakeSegmentMove}
          onTakeSegmentMoveCommit={handleTakeSegmentMoveCommit}
          onClipMove={handleClipMove}
          onClipMoveCommit={handleClipMoveCommit}
          onPxPerSecond={setPxPerSecond}
          onHeightRem={setTimelineH}
        />
      </section>

      {projectLoading ? (
        <ProjectLoadingOverlay
          title={projectName && projectName !== "Untitled" ? projectName : undefined}
          message="Restoring your video, clips, and timeline..."
        />
      ) : null}
      {projectDialog ? (
        <EditorProjectDialog
          kind={projectDialog}
          draftName={savedDraft?.name}
          busy={draftBusy}
          saveDisabled={projectLoading || Boolean(projectToOpen && loadedProject.current?.id !== projectIdRef.current)}
          error={draftError}
          onPrimary={() => { void (projectDialog === "leave" ? saveDraftAndLeave() : continueSavedDraft()); }}
          onSecondary={projectDialog === "leave" ? quitProject : startNewProject}
          onDismiss={() => {
            if (projectDialog === "resume") goHome();
            else { setProjectDialog(null); setDraftError(null); }
          }}
        />
      ) : null}
      {menu ? (
        <ClipContextMenu
          x={menu.x}
          y={menu.y}
          mode={menu.kind}
          frozen={menuClip?.frozen}
          canPaste={!!clipboard}
          hasAudio={false}
          hasCuts={clips.length > 0}
          onAction={onMenuAction}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </main>
  );
}


