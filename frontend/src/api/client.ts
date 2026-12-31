import type {
  AnalyticsData,
  AnalysisStatus,
  AiSettings,
  AuthSession,
  CaptionJob,
  CaptionLanguage,
  CaptionTrack,
  Clip,
  Decision,
  ExperienceLevel,
  FlopDiagnosis,
  Message,
  MindMemory,
  MindTransport,
  Moment,
  NotificationsResponse,
  PlaybookRow,
  PostCheck,
  ProjectState,
  SessionItem,
  User,
  Video,
  YouTubeStatus,
} from "../types";

import {
  fetchBalanced,
  isMultiBackendEnabled,
  selectBackendNode,
} from "../lib/loadBalancer";

const API = "/api";
const CONFIGURED_BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL?.replace(/\/$/, "");
/** Direct backend origin for analytics and uploads that bypass the proxy hop. */
const BACKEND =
  CONFIGURED_BACKEND || "http://127.0.0.1:5000";
const activeBackendOrigin = () =>
  isMultiBackendEnabled() ? selectBackendNode().url : BACKEND;
const UPLOAD_API = CONFIGURED_BACKEND?.startsWith("https://") || isMultiBackendEnabled()
  ? `${activeBackendOrigin()}/api`
  : API;

const TOKEN_KEY = "encore.accessToken";

function storedToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Auth header: protected API calls carry the signed session token. The backend
// verifies it and derives the user id from the token subject.
// ---------------------------------------------------------------------------
function userHeaders(): Record<string, string> {
  const token = storedToken();
  if (token) return { Authorization: `Bearer ${token}` };
  return {};
}

function authTokenParam(): string {
  const token = storedToken();
  return token ? `?access_token=${encodeURIComponent(token)}` : "";
}

function apiErrorDetail(text: string): string {
  if (!text) return "";
  try {
    const body = JSON.parse(text);
    const detail = body?.detail ?? body?.message ?? body?.error;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((item) => item?.msg || item?.message || JSON.stringify(item))
        .join("; ");
    }
    if (detail && typeof detail === "object") {
      return detail.message || JSON.stringify(detail);
    }
  } catch {
    /* Response was plain text/HTML. */
  }
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const detail = apiErrorDetail(text);
    if (res.status === 401 && typeof window !== "undefined" && storedToken()) {
      window.dispatchEvent(new CustomEvent("encore:session-expired", { detail }));
    }
    const error = new Error(`API Error ${res.status} ${res.statusText}${detail ? `: ${detail}` : ""}`);
    Object.assign(error, { status: res.status });
    throw error;
  }
  return res.json();
}

export type RecoveryOptions = {
  onNotice?: (message: string | null) => void;
  shouldStop?: () => boolean;
  timeoutMs?: number;
};

/** Only use for reads or operations the server can safely deduplicate. */
export async function withNetworkRecovery<T>(
  operation: () => Promise<T>, options: RecoveryOptions = {},
): Promise<T> {
  const started = Date.now();
  let failedAt: number | null = null;
  let lastNotice: string | null = null;
  const monitor = window.setInterval(() => {
    const elapsed = Date.now() - (failedAt ?? started);
    const notice = failedAt !== null && elapsed >= 120_000
      ? "Connection error, check your network."
      : elapsed >= 60_000 ? "This is taking longer than usual." : null;
    if (notice !== lastNotice) {
      lastNotice = notice;
      options.onNotice?.(notice);
    }
  }, 1000);
  try {
    for (;;) {
      if (options.shouldStop?.()) throw new DOMException("Stopped by user.", "AbortError");
      if (options.timeoutMs !== undefined && Date.now() - started >= options.timeoutMs) {
        throw new Error("Connection timed out. Please try again.");
      }
      try {
        const result = await operation();
        return result;
      } catch (error) {
        const status = (error as { status?: number })?.status;
        const retryable = error instanceof TypeError ||
          (error instanceof Error && /timed out|timeout|networkerror|failed to fetch/i.test(error.message)) ||
          status === 502 || status === 503 || status === 504 || status === 408;
        if (!retryable) throw error;
        if (failedAt === null) failedAt = Date.now();
        await new Promise((resolve) => window.setTimeout(resolve, 3000));
      }
    }
  } finally {
    window.clearInterval(monitor);
    if (lastNotice !== null) options.onNotice?.(null);
  }
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
  timeoutMessage = "Upload timed out. Check your connection and try again.",
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(timeoutMessage);
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

export const MAX_VIDEO_UPLOAD_MB = 50;
export const MAX_VIDEO_UPLOAD_BYTES = MAX_VIDEO_UPLOAD_MB * 1024 * 1024;

/** Upload a video file to kick off duration probe + background moment detection. */
export async function uploadVideo(
  file: File,
  onProgress?: (progress: number, message: string) => void,
  recovery: RecoveryOptions = {},
): Promise<Video> {
  if (file.size > MAX_VIDEO_UPLOAD_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Video is too large (${sizeMb} MB). Maximum upload size is ${MAX_VIDEO_UPLOAD_MB} MB.`,
    );
  }
  const filename = file.name || "take.mp4";
  const connection = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
  const slowConnection = (connection?.downlink ?? 10) < 2;
  const chunkSize = (slowConnection ? 512 : (connection?.downlink ?? 3) >= 5 ? 4096 : 1024) * 1024;
  const qs = new URLSearchParams({ filename });
  const startQs = new URLSearchParams({ filename, size: String(file.size), chunk_size: String(chunkSize) });
  onProgress?.(9, "Starting upload.");
  const { uploadId, parallelChunks } = await withNetworkRecovery(async () => {
    const start = await fetchWithTimeout(
    `${UPLOAD_API}/videos/chunked/start?${startQs.toString()}`,
    {
      method: "POST",
      headers: userHeaders(),
    },
    30_000,
    );
    return handleResponse<{ uploadId: string; parallelChunks?: boolean }>(start);
  }, recovery);

  let nextIndex = 0;
  let uploaded = 0;
  let failed = false;
  const chunkNotices = new Map<number, string>();
  const chunkCount = Math.ceil(file.size / chunkSize);
  async function sendChunk(index: number) {
    const offset = index * chunkSize;
    const chunk = file.slice(offset, Math.min(offset + chunkSize, file.size));
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await fetchWithTimeout(
          `${UPLOAD_API}/videos/chunked/${encodeURIComponent(uploadId)}/chunk?index=${index}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              ...userHeaders(),
            },
            body: chunk,
          },
          120_000,
        );
        if (!res.ok) {
          if (parallelChunks && attempt < 2 && (res.status === 429 || res.status >= 500)) {
            await new Promise((resolve) => window.setTimeout(resolve, 500 * (attempt + 1)));
            continue;
          }
          await handleResponse(res);
        }
        break;
      } catch (error) {
        // Indexed chunks are safe to retry; legacy append-only uploads are not.
        if (!parallelChunks || attempt >= 2 || !(error instanceof TypeError || (error instanceof Error && error.message.startsWith("Upload timed out")))) {
          throw error;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
    uploaded += chunk.size;
    const percent = file.size > 0 ? uploaded / file.size : 1;
    onProgress?.(
      Math.round(10 + percent * 8),
      `Uploading video (${Math.round(percent * 100)}%).`,
    );
  }
  async function worker() {
    while (!failed && nextIndex < chunkCount) {
      const index = nextIndex++;
      try {
        if (parallelChunks) await withNetworkRecovery(() => sendChunk(index), {
          ...recovery,
          onNotice: (notice) => {
            if (notice) chunkNotices.set(index, notice);
            else chunkNotices.delete(index);
            const notices = [...chunkNotices.values()];
            recovery.onNotice?.(notices.find((message) => message.startsWith("Connection error")) ?? notices[0] ?? null);
          },
        });
        else await sendChunk(index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(parallelChunks ? (slowConnection ? 2 : 3) : 1, chunkCount) }, () => worker()),
  );
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }

  onProgress?.(19, "Finishing upload.");
  return withNetworkRecovery(async () => {
    const finish = await fetchWithTimeout(
      `${UPLOAD_API}/videos/chunked/${encodeURIComponent(uploadId)}/finish?${qs.toString()}`,
      { method: "POST", headers: userHeaders() },
      120_000,
    );
    return handleResponse<Video>(finish);
  }, recovery);
}

/** Retrieve video metadata by id. */
export async function getVideo(videoId: string, recovery?: RecoveryOptions): Promise<Video> {
  const read = async () => {
    const res = await fetchWithTimeout(`${API}/videos/${encodeURIComponent(videoId)}`, {
      headers: userHeaders(),
    }, 30_000);
    return handleResponse<Video>(res);
  };
  return recovery ? withNetworkRecovery(read, recovery) : read();
}

/** Same-origin URL for the original take file â€” used to resume playback. */
export function videoFileUrl(videoId: string): string {
  return `${API}/videos/${encodeURIComponent(videoId)}/file${authTokenParam()}`;
}

/** Download URL for a rendered clip file. */
export function clipFileUrl(clipId: string): string {
  return `${API}/clips/${encodeURIComponent(clipId)}/file${authTokenParam()}`;
}

/** List proposed moments for a video. */
export async function listMoments(videoId: string, recovery?: RecoveryOptions): Promise<Moment[]> {
  const read = async () => {
    const res = await fetchWithTimeout(`${API}/moments/${encodeURIComponent(videoId)}`, {
      headers: userHeaders(),
    }, 30_000);
    return handleResponse<Moment[]>(res);
  };
  return recovery ? withNetworkRecovery(read, recovery) : read();
}

/** Current AI analysis stage for a video's moment detection job. */
export async function getAnalysisStatus(videoId: string, recovery?: RecoveryOptions): Promise<AnalysisStatus> {
  const read = async () => {
    const res = await fetchWithTimeout(`${API}/videos/${encodeURIComponent(videoId)}/analysis`, {
      headers: userHeaders(),
    }, 30_000);
    return handleResponse<AnalysisStatus>(res);
  };
  return recovery ? withNetworkRecovery(read, recovery) : read();
}

/** Persisted creator-level AI permission mode. */
export async function getAiSettings(): Promise<AiSettings> {
  const res = await fetch(`${API}/settings/ai`, {
    headers: userHeaders(),
  });
  return handleResponse<AiSettings>(res);
}

export async function updateAiSettings(
  aiPermissionMode?: AiSettings["aiPermissionMode"],
  reviewWindowHours?: AiSettings["reviewWindowHours"],
): Promise<AiSettings> {
  const payload: Record<string, unknown> = {};
  if (aiPermissionMode) payload.aiPermissionMode = aiPermissionMode;
  if (reviewWindowHours !== undefined) payload.reviewWindowHours = reviewWindowHours;
  const res = await fetch(`${API}/settings/ai`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(payload),
  });
  return handleResponse<AiSettings>(res);
}

export async function exportUserData(): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}/settings/export`, {
    headers: userHeaders(),
  });
  return handleResponse<Record<string, unknown>>(res);
}

export async function listSessions(): Promise<SessionItem[]> {
  const res = await fetch(`${API}/auth/sessions`, {
    headers: userHeaders(),
  });
  return handleResponse<SessionItem[]>(res);
}

export async function revokeSession(sessionId: string): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    headers: userHeaders(),
  });
  return handleResponse<{ message: string }>(res);
}

export async function signOutAllDevices(): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/sessions/sign-out-all`, {
    method: "POST",
    headers: userHeaders(),
  });
  return handleResponse<{ message: string }>(res);
}

export async function requestPasswordChangeCode(
  currentPassword: string,
): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/change-password/request`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ currentPassword }),
  });
  return handleResponse<{ message: string }>(res);
}

export async function confirmPasswordChange(
  code: string,
  newPassword: string,
  confirmPassword: string,
): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/change-password/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ code, newPassword, confirmPassword }),
  });
  return handleResponse<{ message: string }>(res);
}

export async function logoutSession(): Promise<void> {
  await fetch(`${API}/auth/logout`, {
    method: "POST",
    credentials: "include",
    headers: userHeaders(),
  }).catch(() => {});
}

export async function checkSession(): Promise<{
  user: AuthSession["user"];
  idleTimeoutSeconds: number;
}> {
  const res = await fetch(`${API}/auth/session`, {
    credentials: "include",
    headers: userHeaders(),
  });
  return handleResponse(res);
}

async function fetchWith429Retry(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const urlStr = typeof input === "string" ? input : "";
  const doFetch = () =>
    isMultiBackendEnabled() && urlStr.startsWith(`${API}/`)
      ? fetchBalanced(urlStr.slice(API.length), init)
      : fetch(input, init);
  const res = await doFetch();
  if (res.status !== 429) return res;
  const rawRetryAfter = res.headers.get("retry-after");
  const parsed = rawRetryAfter ? Number(rawRetryAfter) : NaN;
  const delayMs = Number.isFinite(parsed)
    ? Math.min(Math.max(parsed * 1000, 1000), 3000)
    : 1200;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  return doFetch();
}

export async function startGitHubAuth(
  mode: "signin" | "signup" = "signin",
  nextPath?: string | null,
): Promise<{ authUrl: string }> {
  const params = new URLSearchParams({ mode });
  if (nextPath && nextPath.startsWith("/") && !nextPath.startsWith("//")) {
    params.set("next", nextPath);
  }
  const res = await fetchWith429Retry(`${API}/auth/github/start?${params.toString()}`, {
    credentials: "include",
  });
  return handleResponse<{ authUrl: string }>(res);
}

export async function exchangeGitHubCode(code: string): Promise<AuthSession> {
  const res = await fetchWith429Retry(`${API}/auth/github/exchange`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return handleResponse<AuthSession>(res);
}

export async function getPasskeyRegisterOptions(): Promise<any> {
  const res = await fetch(`${API}/auth/passkey/register/options`, {
    method: "POST",
    credentials: "include",
    headers: userHeaders(),
  });
  return handleResponse(res);
}

export async function verifyPasskeyRegister(payload: {
  credentialId: string;
  publicKey: string;
  clientDataJSON: string;
  transports: string[];
}): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/passkey/register/verify`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(payload),
  });
  return handleResponse<{ message: string }>(res);
}

export async function getPasskeyLoginOptions(email?: string): Promise<any> {
  const res = await fetchWith429Retry(`${API}/auth/passkey/login/options`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: email?.trim() || null }),
  });
  return handleResponse(res);
}

export async function verifyPasskeyLogin(payload: {
  credentialId: string;
  clientDataJSON: string;
}): Promise<AuthSession> {
  const res = await fetchWith429Retry(`${API}/auth/passkey/login/verify`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse<AuthSession>(res);
}

/** Clear proposed moments and rerun AI analysis for an existing upload. */
export async function retryAnalysis(videoId: string): Promise<AnalysisStatus> {
  const res = await fetch(
    `${API}/videos/${encodeURIComponent(videoId)}/analysis/retry`,
    {
      method: "POST",
      headers: userHeaders(),
    }
  );
  return handleResponse<AnalysisStatus>(res);
}

/** Accept or reject a moment. */
export async function decideMoment(
  momentId: string,
  decision: Decision
): Promise<Moment> {
  const res = await fetch(
    `${API}/moments/${encodeURIComponent(momentId)}/decide`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...userHeaders() },
      body: JSON.stringify({ decision }),
    }
  );
  return handleResponse<Moment>(res);
}

/** List generated clips for a video. */
export async function listClips(videoId: string, recovery?: RecoveryOptions): Promise<Clip[]> {
  const read = async () => {
    const res = await fetchWithTimeout(`${API}/clips/${encodeURIComponent(videoId)}`, {
      headers: userHeaders(),
    }, 30_000);
    return handleResponse<Clip[]>(res);
  };
  return recovery ? withNetworkRecovery(read, recovery) : read();
}

/** Regenerate one cut's title, description, hashtags, and tags. */
export async function rewriteClip(
  clipId: string,
  source?: { label?: string; reason?: string }
): Promise<Clip> {
  const res = await fetch(`${API}/clips/${encodeURIComponent(clipId)}/rewrite`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(source ?? {}),
  });
  return handleResponse<Clip>(res);
}

/** Re-render a clip on disk with ffmpeg. */
export async function renderClip(
  clipId: string,
  captionTrack?: CaptionTrack | null
): Promise<Clip> {
  const res = await fetch(
    `${API}/clips/${encodeURIComponent(clipId)}/render`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...userHeaders() },
      body: JSON.stringify({ captionTrack: captionTrack ?? null }),
    }
  );
  return handleResponse<Clip>(res);
}

/** Create a clip from an arbitrary range of the take. */
export async function createClip(input: {
  videoId: string;
  start: number;
  end: number;
  title?: string;
  caption?: string;
  hashtags?: string[];
  tags?: string[];
  momentId?: string;
  label?: string;
}): Promise<Clip> {
  const res = await fetch(`${API}/clips`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(input),
  });
  return handleResponse<Clip>(res);
}

/** Persist edits (caption/title/tags/trim) to an unposted clip. */
export async function updateClip(
  clipId: string,
  patch: Partial<
    Pick<Clip, "title" | "caption" | "hashtags" | "tags" | "start" | "end">
  >
): Promise<Clip> {
  const res = await fetch(`${API}/clips/${encodeURIComponent(clipId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(patch),
  });
  return handleResponse<Clip>(res);
}

/** Remove one hashtag from a draft clip and persist the choice. */
export async function removeClipHashtag(
  clipId: string,
  hashtag: string
): Promise<Clip> {
  const res = await fetch(
    `${API}/clips/${encodeURIComponent(clipId)}/hashtags/${encodeURIComponent(hashtag)}`,
    { method: "DELETE", headers: userHeaders() }
  );
  return handleResponse<Clip>(res);
}

/** Start generating timed on-video captions for a clip.
 *
 * Returns the job, not the captions: reading the take through whisper is far
 * too slow to hold a request open for with nothing on screen, so the caller
 * polls `getCaptionJob` and shows the progress it reports. */
export async function generateCaptionTrack(input: {
  clipId: string;
  videoId?: string;
  title: string;
  caption: string;
  start: number;
  end: number;
  language: CaptionLanguage;
  /** The frame the captions are drawn into, so cues are budgeted to fit it. */
  aspect: string;
}): Promise<CaptionJob> {
  const res = await fetch(`${API}/captions/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(input),
  });
  return handleResponse<CaptionJob>(res);
}

/** Where a clip's caption run has got to. */
export async function getCaptionJob(clipId: string): Promise<CaptionJob> {
  const res = await fetch(
    `${API}/captions/${encodeURIComponent(clipId)}/job`,
    { headers: userHeaders() }
  );
  return handleResponse<CaptionJob>(res);
}

/** Publish a clip to YouTube. */
export async function postClip(
  clipId: string,
  recovery: RecoveryOptions = {},
  onProgress?: (job: { message: string; progress?: number }) => void,
): Promise<{ postId: string; postUrl: string }> {
  type PublishJob = { done: boolean; stage: string; message: string; progress?: number; postId?: string; postUrl?: string };
  const url = `${API}/posts/${encodeURIComponent(clipId)}/job`;
  const read = async (method: string) => handleResponse<PublishJob>(await fetchWithTimeout(url, {
    method, headers: userHeaders(),
  }, 30_000));
  let job = await withNetworkRecovery(() => read("POST"), recovery);
  const started = Date.now();
  while (!job.done) {
    onProgress?.(job);
    if (job.stage === "reconnecting") recovery.onNotice?.(job.message);
    else if (Date.now() - started >= 60_000) recovery.onNotice?.("This is taking longer than usual.");
    await new Promise((resolve) => window.setTimeout(resolve, 1500));
    job = await withNetworkRecovery(() => read("GET"), recovery);
  }
  recovery.onNotice?.(null);
  if (job.stage !== "complete" || !job.postId || !job.postUrl) throw new Error(job.message || "YouTube publishing failed.");
  return { postId: job.postId, postUrl: job.postUrl };
}

export async function waitForMedia(url: string, recovery: RecoveryOptions): Promise<void> {
  return withNetworkRecovery(async () => {
    let targetUrl = url;
    if (typeof window !== "undefined" && targetUrl.includes("/api/videos/")) {
      const token = storedToken();
      if (token) {
        try {
          const parsed = new URL(targetUrl, window.location.origin);
          parsed.searchParams.set("access_token", token);
          targetUrl = `${parsed.pathname}${parsed.search}`;
        } catch {
          /* keep original url */
        }
      }
    }
    const response = await fetchWithTimeout(
      targetUrl,
      {
        credentials: "include",
        headers: { Range: "bytes=0-0", ...userHeaders() },
      },
      30_000,
    );
    if (!response.ok) {
      if (response.status === 404 || response.status === 410) throw new Error("The source video is no longer available. Upload it again.");
      await handleResponse(response);
    }
    await response.body?.cancel();
  }, recovery);
}

export async function stopPublishJob(clipId: string, recovery: RecoveryOptions) {
  type Job = {
    stage: string; done: boolean; postId?: string; postUrl?: string;
  };
  const url = `${API}/posts/${encodeURIComponent(clipId)}/job`;
  let job = await withNetworkRecovery(async () => handleResponse<Job>(await fetchWithTimeout(`${url}/cancel`, {
    method: "POST", headers: userHeaders(),
  }, 30_000)), recovery);
  while (!job.done) {
    await new Promise((resolve) => window.setTimeout(resolve, 1500));
    job = await withNetworkRecovery(async () => handleResponse<Job>(await fetchWithTimeout(url, {
      headers: userHeaders(),
    }, 30_000)), recovery);
  }
  return job;
}

/** Check view count and verdict for a published post. */
export async function checkPost(postId: string): Promise<PostCheck> {
  const res = await fetchWithTimeout(
    `${API}/posts/${encodeURIComponent(postId)}/check`,
    { headers: userHeaders() }, 30_000,
  );
  return handleResponse<PostCheck>(res);
}

export async function getYouTubeStatusWithMeta(): Promise<{
  data: YouTubeStatus;
  refreshing: boolean;
}> {
  const res = await fetch(`${API}/youtube/status`, {
    credentials: "include",
    cache: "no-store",
    headers: userHeaders(),
  });
  const refreshing = res.headers.get("x-youtube-refreshing") === "1";
  const data = await handleResponse<YouTubeStatus>(res);
  return { data, refreshing };
}

export async function getYouTubeStatus(): Promise<YouTubeStatus> {
  return (await getYouTubeStatusWithMeta()).data;
}

export async function connectYouTube(
  returnTo?: "/settings" | "/onboarding" | "/profile",
): Promise<{ authUrl: string }> {
  const qs = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : "";
  const res = await fetch(`${API}/youtube/connect${qs}`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    headers: userHeaders(),
  });
  return handleResponse<{ authUrl: string }>(res);
}

export async function disconnectYouTube(): Promise<YouTubeStatus> {
  const res = await fetch(`${API}/youtube/disconnect`, {
    method: "DELETE",
    credentials: "include",
    cache: "no-store",
    headers: userHeaders(),
  });
  return handleResponse<YouTubeStatus>(res);
}

/** List one project's chat thread. */
export async function listMessages(threadId: string, recovery?: RecoveryOptions): Promise<Message[]> {
  const load = async () => {
    const res = await fetchWithTimeout(`${API}/messages/${encodeURIComponent(threadId)}`, {
      headers: userHeaders(), cache: "no-store",
    }, 30_000, "Chat history timed out. Check your connection and try again.");
    return handleResponse<Message[]>(res);
  };
  return recovery ? withNetworkRecovery(load, recovery) : load();
}
export const getMessages = listMessages;

/** Send a chat message through the same-origin API rewrite.
 *
 * This keeps production chat requests out of the browser's CORS path. Both the
 * Next development proxy and Vercel rewrite forward /api to the backend, and
 * the development proxy timeout is raised in next.config.ts for slow replies.
 */
export async function sendMessage(
  threadId: string,
  text: string
): Promise<Message> {
  const res = await fetch(`${API}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ threadId, text }),
  });
  return handleResponse<Message>(res);
}

/** Persist an editor event into the project's chat/memory thread. */
export async function saveEditorEvent(
  threadId: string,
  text: string,
  role: "mind" | "you" = "mind"
): Promise<Message> {
  const res = await fetch(`${API}/messages/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ threadId, text, role }),
  });
  return handleResponse<Message>(res);
}

/** Poll a project thread until the Mind's reply lands, or give up (null). */
export async function waitForMindReply(
  threadId: string,
  since: number,
  opts: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<Message | null> {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const intervalMs = opts.intervalMs ?? 2_000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    try {
      const history = await listMessages(threadId);
      const replies = history.filter(
        (m) => m.role === "mind" && m.createdAt >= since
      );
      if (replies.length > 0) return replies[replies.length - 1];
    } catch {
      // Keep polling
    }
  }
  return null;
}

/** Check backend health and capabilities. */
export async function getHealth(): Promise<{
  status: string;
  capabilities: {
    ffmpeg: boolean;
    ffprobe: boolean;
    whisper: boolean;
    minds: boolean;
    gemini: boolean;
    youtube: boolean;
  };
}> {
  const res = await fetch(`${API}/health`);
  return handleResponse<{
    status: string;
    capabilities: {
      ffmpeg: boolean;
      ffprobe: boolean;
      whisper: boolean;
      minds: boolean;
      gemini: boolean;
      youtube: boolean;
    };
  }>(res);
}

/** Register a new user with email and password. */
export async function signUp(input: {
  email: string;
  password: string;
  name?: string;
}): Promise<AuthSession> {
  const res = await fetch(`${API}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<AuthSession>(res);
}

/** Authenticate with email and password. */
export async function signInWithCredentials(input: {
  email: string;
  password: string;
}): Promise<AuthSession> {
  const res = await fetch(`${API}/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<AuthSession>(res);
}

/** Request a 6-digit passwordless sign-in code sent to the given email. */
export async function requestEmailCode(email: string): Promise<{ message: string }> {
  const res = await fetchWith429Retry(`${API}/auth/email/request-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  return handleResponse<{ message: string }>(res);
}

/** Verify the 6-digit email sign-in code and start a session. */
export async function verifyEmailCode(email: string, code: string): Promise<AuthSession> {
  const res = await fetchWith429Retry(`${API}/auth/email/verify-code`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code }),
  });
  return handleResponse<AuthSession>(res);
}

/** Request a secure, single-use magic sign-in link sent to the given email. */
export async function requestMagicLink(email: string): Promise<{ message: string }> {
  const res = await fetchWith429Retry(`${API}/auth/email/magic-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  return handleResponse<{ message: string }>(res);
}

/** Verify a magic-link token and start an authenticated session. */
export async function verifyMagicLink(token: string): Promise<AuthSession> {
  const res = await fetchWith429Retry(`${API}/auth/email/magic-link/verify`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  return handleResponse<AuthSession>(res);
}

/** Sync Google OAuth profile with backend database. */
export async function syncGoogleUser(input: {
  email: string;
  name?: string;
  picture?: string;
  sub?: string;
}): Promise<AuthSession> {
  const res = await fetchWith429Retry(`${API}/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<AuthSession>(res);
}

export async function updateProfile(payload: {
  name?: string;
  email?: string;
  picture?: string;
  handle?: string;
  niche?: string;
  bio?: string;
  experienceLevel?: ExperienceLevel;
  subscriberCount?: number;
  onboarded?: boolean;
}): Promise<User> {
  const res = await fetch(`${API}/auth/profile`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(payload),
  });
  return handleResponse<User>(res);
}

/** Permanently deactivate and remove the current user account. */
export async function deactivateAccount(): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/account`, {
    method: "DELETE",
    credentials: "include",
    headers: userHeaders(),
  });
  return handleResponse<{ message: string }>(res);
}

/** Step 1 of deactivation: email a 6-digit OTP code. */
export async function requestDeactivationCode(
  reason = "",
): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/account/deactivate/request-code`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ reason }),
  });
  return handleResponse<{ message: string }>(res);
}

/** Verify the 6-digit deactivation OTP before showing the exit reason step. */
export async function verifyDeactivationCode(
  code: string,
): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/account/deactivate/verify-code`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ code }),
  });
  return handleResponse<{ message: string }>(res);
}

/** Step 2 of deactivation: record reason and schedule deletion in 7 days. */
export async function confirmAccountDeactivation(
  reason: string,
  code?: string,
): Promise<{ message: string }> {
  const res = await fetch(`${API}/auth/account/deactivate/confirm`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ reason, ...(code ? { code } : {}) }),
  });
  return handleResponse<{ message: string }>(res);
}

/** Request a 6-digit password reset verification code. */
export async function forgotPassword(input: {
  email: string;
  confirmEmail: string;
}): Promise<{ message: string; status: string }> {
  const res = await fetch(`${API}/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<{ message: string; status: string }>(res);
}

/** Reset password using the 6-digit verification code. */
export async function resetPassword(input: {
  email: string;
  code: string;
  newPassword: string;
}): Promise<{ message: string; status: string }> {
  const res = await fetch(`${API}/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return handleResponse<{ message: string; status: string }>(res);
}

/* =========================================================================
   PROJECTS
   ========================================================================= */

export async function saveProject(
  input: Partial<ProjectState> & { name: string }
): Promise<ProjectState> {
  const res = await fetch(`${API}/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(input),
  });
  return handleResponse<ProjectState>(res);
}

export async function updateProject(
  projectId: string,
  input: Partial<ProjectState>
): Promise<ProjectState> {
  const res = await fetch(`${API}/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(input),
  });
  return handleResponse<ProjectState>(res);
}

export async function listProjects(): Promise<ProjectState[]> {
  const res = await fetch(`${API}/projects`, { headers: userHeaders() });
  return handleResponse<ProjectState[]>(res);
}

export async function getProject(projectId: string, recovery?: RecoveryOptions): Promise<ProjectState> {
  const read = async () => {
    const res = await fetchWithTimeout(`${API}/projects/${encodeURIComponent(projectId)}`, {
      headers: userHeaders(),
    }, 30_000);
    return handleResponse<ProjectState>(res);
  };
  return recovery ? withNetworkRecovery(read, recovery) : read();
}

export async function deleteProject(
  projectId: string
): Promise<{ message: string; status: string }> {
  const res = await fetch(`${API}/projects/${encodeURIComponent(projectId)}`, {
    method: "DELETE",
    headers: userHeaders(),
  });
  return handleResponse<{ message: string; status: string }>(res);
}

export async function getProjectProgress(projectId: string): Promise<import("@/types").ProjectProgress> {
  const res = await fetchWithTimeout(`${API}/projects/${encodeURIComponent(projectId)}/progress`, {
    headers: userHeaders(),
  }, 15_000);
  return handleResponse<import("@/types").ProjectProgress>(res);
}

export async function updateProjectProgress(
  projectId: string,
  input: Partial<Omit<import("@/types").ProjectProgress, "projectId" | "updatedAt">>
): Promise<import("@/types").ProjectProgress> {
  const res = await fetch(`${API}/projects/${encodeURIComponent(projectId)}/progress`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(input),
  });
  return handleResponse<import("@/types").ProjectProgress>(res);
}

/* =========================================================================
   ANALYTICS & PLAYBOOK
   ========================================================================= */

export async function getAnalyticsWithMeta(): Promise<{
  data: AnalyticsData;
  refreshing: boolean;
}> {
  const res = await fetch(`${API}/analytics`, { headers: userHeaders() });
  const refreshing = res.headers.get("x-analytics-refreshing") === "1";
  const data = await handleResponse<AnalyticsData>(res);
  return { data, refreshing };
}

export async function getAnalytics(): Promise<AnalyticsData> {
  return (await getAnalyticsWithMeta()).data;
}

export async function diagnoseProject(projectId: string): Promise<FlopDiagnosis> {
  const res = await fetch(
    `${API}/analytics/diagnose/${encodeURIComponent(projectId)}`,
    {
      method: "POST",
      headers: userHeaders(),
    },
  );
  return handleResponse<FlopDiagnosis>(res);
}

export async function getPlaybook(): Promise<PlaybookRow[]> {
  const res = await fetch(`${API}/analytics/playbook`, {
    headers: userHeaders(),
  });
  return handleResponse<PlaybookRow[]>(res);
}

export async function updatePlaybookRule(rule: PlaybookRow): Promise<PlaybookRow> {
  const res = await fetch(`${API}/analytics/playbook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(rule),
  });
  return handleResponse<PlaybookRow>(res);
}

/* =========================================================================
   MINDS & PERSISTENT MEMORY
   ========================================================================= */

export async function getMindMemories(category?: string): Promise<MindMemory[]> {
  const qs = category ? `?category=${encodeURIComponent(category)}` : "";
  const res = await fetch(`${API}/mind/memories${qs}`, {
    headers: userHeaders(),
  });
  return handleResponse<MindMemory[]>(res);
}

export async function addMindMemory(input: {
  category: string;
  content: string;
  key?: string;
  metadataJson?: string;
}): Promise<MindMemory> {
  const res = await fetch(`${API}/mind/memories`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify(input),
  });
  return handleResponse<MindMemory>(res);
}

export async function deleteMindMemory(id: string): Promise<{ status: string }> {
  const res = await fetch(`${API}/mind/memories/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: userHeaders(),
  });
  return handleResponse<{ status: string }>(res);
}

export async function getMindStatus(): Promise<{
  status: string;
  mindsAvailable: boolean;
  persistentMemoryEnabled: boolean;
  memoriesCount: number;
  transport: MindTransport | null;
}> {
  const res = await fetch(`${API}/mind/status`, { headers: userHeaders() });
  return handleResponse<any>(res);
}

// ---------------------------------------------------------------------------
// In-app Notifications
// ---------------------------------------------------------------------------

export async function getNotifications(): Promise<NotificationsResponse> {
  const res = await fetch(`${API}/notifications`, {
    credentials: "include",
    headers: userHeaders(),
  });
  return handleResponse<NotificationsResponse>(res);
}

export async function markNotificationRead(
  notificationId: string,
): Promise<{ ok: boolean; unreadCount: number }> {
  const res = await fetch(
    `${API}/notifications/${encodeURIComponent(notificationId)}/read`,
    {
      method: "POST",
      credentials: "include",
      headers: userHeaders(),
    },
  );
  return handleResponse<{ ok: boolean; unreadCount: number }>(res);
}





export async function markAllNotificationsRead(): Promise<{
  ok: boolean;
  unreadCount: number;
}> {
  const res = await fetch(`${API}/notifications/read-all`, {
    method: "POST",
    credentials: "include",
    headers: userHeaders(),
  });
  return handleResponse<{ ok: boolean; unreadCount: number }>(res);
}



export async function deleteNotification(
  notificationId: string,
): Promise<{ ok: boolean; unreadCount: number }> {
  const res = await fetch(
    `${API}/notifications/${encodeURIComponent(notificationId)}`,
    {
      method: "DELETE",
      credentials: "include",
      headers: userHeaders(),
    },
  );
  return handleResponse<{ ok: boolean; unreadCount: number }>(res);
}

// ---------------------------------------------------------------------------
// Admin Operations Console & Invite Flow
// ---------------------------------------------------------------------------

const ADMIN_TOKEN_KEY = "encore.adminToken";

export function getStoredAdminToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredAdminToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) window.sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    else window.sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

function adminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getStoredAdminToken();
  return {
    ...userHeaders(),
    ...(token ? { "X-Admin-Token": token } : {}),
    ...extra,
  };
}

export async function getAdminAuthStatus(): Promise<import("@/types").AdminAuthStatus> {
  const res = await fetch(`${API}/admin/auth/status`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<import("@/types").AdminAuthStatus>(res);
}

export async function requestAdminOtp(): Promise<{ message: string }> {
  const res = await fetch(`${API}/admin/auth/otp/request`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<{ message: string }>(res);
}

export async function verifyAdminOtp(
  code: string,
): Promise<import("@/types").AdminStepUpResponse> {
  const res = await fetch(`${API}/admin/auth/otp/verify`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ code }),
  });
  const data = await handleResponse<import("@/types").AdminStepUpResponse>(res);
  if (data.adminToken) setStoredAdminToken(data.adminToken);
  return data;
}

export async function getAdminPasskeyOptions(): Promise<any> {
  const res = await fetch(`${API}/admin/auth/passkey/options`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<any>(res);
}

export async function verifyAdminPasskey(payload: {
  credentialId: string;
  clientDataJSON: string;
}): Promise<import("@/types").AdminStepUpResponse> {
  const res = await fetch(`${API}/admin/auth/passkey/verify`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  const data = await handleResponse<import("@/types").AdminStepUpResponse>(res);
  if (data.adminToken) setStoredAdminToken(data.adminToken);
  return data;
}

export async function lockAdminSession(): Promise<{ locked: boolean }> {
  const res = await fetch(`${API}/admin/auth/lock`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders(),
  });
  setStoredAdminToken(null);
  return handleResponse<{ locked: boolean }>(res);
}

export async function inspectAdminInvite(
  token: string,
): Promise<import("@/types").AdminInviteInfo> {
  const res = await fetch(
    `${API}/admin/invites/inspect?token=${encodeURIComponent(token)}`,
    { credentials: "include" },
  );
  return handleResponse<import("@/types").AdminInviteInfo>(res);
}

export async function respondAdminInvite(
  token: string,
  decision: "accept" | "reject",
): Promise<{ status: string; role: string; message: string }> {
  const res = await fetch(`${API}/admin/invites/respond`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...userHeaders() },
    body: JSON.stringify({ token, decision }),
  });
  return handleResponse<{ status: string; role: string; message: string }>(res);
}

export async function getAdminTeam(): Promise<import("@/types").AdminTeamData> {
  const res = await fetch(`${API}/admin/team`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<import("@/types").AdminTeamData>(res);
}

export async function inviteAdmin(
  email: string,
  role: import("@/types").AdminRole = "editor",
): Promise<{
  invite: import("@/types").AdminInviteRow;
  emailSent: boolean;
  emailError?: string;
  message: string;
  inviteUrl?: string;
}> {
  const res = await fetch(`${API}/admin/team/invite`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ email, role }),
  });
  return handleResponse(res);
}

export async function updateAdminRole(
  userId: string,
  role: import("@/types").AdminRole,
): Promise<{ status: string; userId: string; role: import("@/types").AdminRole; roleLabel: string }> {
  const res = await fetch(`${API}/admin/team/${encodeURIComponent(userId)}/role`, {
    method: "PATCH",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ role }),
  });
  return handleResponse(res);
}

export async function revokeAdminInvite(inviteId: string): Promise<{ status: string }> {
  const res = await fetch(`${API}/admin/team/invites/${encodeURIComponent(inviteId)}`, {
    method: "DELETE",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse(res);
}

export async function removeAdmin(userId: string): Promise<{ status: string }> {
  const res = await fetch(`${API}/admin/team/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse(res);
}

export async function getAdminOverview(): Promise<import("@/types").AdminOverview> {
  const res = await fetch(`${API}/admin/overview`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<import("@/types").AdminOverview>(res);
}

export async function getAdminUsers(
  q = "",
): Promise<{ users: import("@/types").AdminUserRow[]; total: number }> {
  const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
  const res = await fetch(`${API}/admin/users${qs}`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse(res);
}

export async function adminRevokeUserSessions(userId: string): Promise<{ status: string }> {
  const res = await fetch(`${API}/admin/users/${encodeURIComponent(userId)}/revoke-sessions`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse(res);
}

export async function adminReactivateUser(userId: string): Promise<{ status: string }> {
  const res = await fetch(`${API}/admin/users/${encodeURIComponent(userId)}/reactivate`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse(res);
}

export async function adminSuspendUser(
  userId: string,
  suspended: boolean,
  reason = "",
): Promise<{ status: string; suspended: boolean }> {
  const res = await fetch(`${API}/admin/users/${encodeURIComponent(userId)}/suspend`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ suspended, reason }),
  });
  return handleResponse(res);
}

export async function getAdminJobs(): Promise<import("@/types").AdminJobsData> {
  const res = await fetch(`${API}/admin/jobs`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<import("@/types").AdminJobsData>(res);
}

export async function adminClearJob(
  kind: "analysis" | "caption" | "publish" | "progress",
  id: string,
): Promise<{ status: string }> {
  const res = await fetch(`${API}/admin/jobs/clear`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ kind, id }),
  });
  return handleResponse(res);
}

export async function getAdminAi(): Promise<import("@/types").AdminAiData> {
  const res = await fetch(`${API}/admin/ai`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<import("@/types").AdminAiData>(res);
}

export async function updateEditorialDna(
  section: string,
  content: string,
): Promise<{
  status: string;
  section: string;
  editorialDna: Record<string, string>;
  editorialDnaMeta: Record<
    string,
    { isCustom: boolean; updatedBy: string; updatedAt: number | null }
  >;
}> {
  const res = await fetch(`${API}/admin/ai/dna/${encodeURIComponent(section)}`, {
    method: "PUT",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ content }),
  });
  return handleResponse(res);
}

export async function resetEditorialDna(
  section: string,
): Promise<{
  status: string;
  section: string;
  editorialDna: Record<string, string>;
  editorialDnaMeta: Record<
    string,
    { isCustom: boolean; updatedBy: string; updatedAt: number | null }
  >;
}> {
  const res = await fetch(`${API}/admin/ai/dna/${encodeURIComponent(section)}`, {
    method: "DELETE",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse(res);
}

export async function adminDeleteAiLesson(
  index: number,
): Promise<{ status: string; aiLessons: string[] }> {
  const res = await fetch(`${API}/admin/ai/lessons/${index}`, {
    method: "DELETE",
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse(res);
}

export async function getAdminStorage(): Promise<import("@/types").AdminStorageData> {
  const res = await fetch(`${API}/admin/storage`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<import("@/types").AdminStorageData>(res);
}

export async function adminCleanupStorage(
  target: "proxies" | "orphans" | "expired_accounts",
): Promise<{
  removedFiles: number;
  freedBytes: number;
  purgedAccounts: number;
  storage: import("@/types").AdminStorageData;
}> {
  const res = await fetch(`${API}/admin/storage/cleanup`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ target }),
  });
  return handleResponse(res);
}

export async function getAdminAudit(): Promise<import("@/types").AdminAuditData> {
  const res = await fetch(`${API}/admin/audit`, {
    credentials: "include",
    headers: adminHeaders(),
  });
  return handleResponse<import("@/types").AdminAuditData>(res);
}

export async function adminTestEmail(email?: string): Promise<{
  sent: boolean;
  to: string;
  provider: string | null;
  error: string | null;
}> {
  const res = await fetch(`${API}/admin/email/test`, {
    method: "POST",
    credentials: "include",
    headers: adminHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(email ? { email } : {}),
  });
  return handleResponse(res);
}

export async function getLoadBalancerStatus(): Promise<import("@/types").LoadBalancerStatus> {
  const res = await fetch("/api/lb/status", {
    cache: "no-store",
  });
  return handleResponse<import("@/types").LoadBalancerStatus>(res);
}
