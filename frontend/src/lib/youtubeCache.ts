import * as api from "@/api/client";
import type { YouTubeStatus } from "@/types";

const keyFor = (userId?: string | null) => `encore.youtube.cache.${userId ?? "anon"}`;

const memoryCache = new Map<string, YouTubeStatus>();
const inFlight = new Map<string, Promise<{ data: YouTubeStatus; refreshing: boolean }>>();

/** Return the last known YouTube status for instant first paint. */
export function readCachedYouTubeStatus(userId?: string | null): YouTubeStatus | null {
  const key = keyFor(userId);
  const mem = memoryCache.get(key);
  if (mem) return mem;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as YouTubeStatus;
    if (parsed && typeof parsed.connected === "boolean") {
      memoryCache.set(key, parsed);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedYouTubeStatus(
  userId: string | null | undefined,
  data: YouTubeStatus,
): void {
  const key = keyFor(userId);
  memoryCache.set(key, data);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    /* storage full or unavailable */
  }
}

function fetchYouTubeStatusDeduped(
  userId?: string | null,
): Promise<{ data: YouTubeStatus; refreshing: boolean }> {
  const key = keyFor(userId);
  const existing = inFlight.get(key);
  if (existing) return existing;

  const promise = api
    .getYouTubeStatusWithMeta()
    .then((result) => {
      if (result?.data) {
        writeCachedYouTubeStatus(userId, result.data);
      }
      return result;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}

/** Warm the YouTube channel/subscriber cache as soon as auth is ready. */
export function prefetchYouTubeStatus(userId?: string | null): void {
  if (typeof window === "undefined" || !userId) return;
  void fetchYouTubeStatusDeduped(userId).catch(() => {});
}

/**
 * Load YouTube status immediately from cache, refresh from the backend (with
 * one follow-up when live stats are refreshing in the background), and
 * optionally poll while the tab is visible so new subscribers show up promptly.
 */
export function loadYouTubeStatus(
  userId: string | null | undefined,
  onData: (data: YouTubeStatus) => void,
  options?: { pollIntervalMs?: number },
): () => void {
  let cancelled = false;
  let followUpTimer: number | null = null;
  let pollTimer: number | null = null;

  const cached = readCachedYouTubeStatus(userId);
  if (cached) onData(cached);

  const FOLLOW_UP_DELAYS = [700, 1800, 3500];

  const runFetch = (followUpIndex: number) => {
    fetchYouTubeStatusDeduped(userId)
      .then(({ data, refreshing }) => {
        if (cancelled || !data) return;
        onData(data);
        if (refreshing && followUpIndex < FOLLOW_UP_DELAYS.length) {
          if (followUpTimer !== null) window.clearTimeout(followUpTimer);
          followUpTimer = window.setTimeout(() => {
            if (!cancelled) runFetch(followUpIndex + 1);
          }, FOLLOW_UP_DELAYS[followUpIndex]);
        }
      })
      .catch(() => {
        /* Keep last known value during transient errors */
      });
  };

  runFetch(0);

  const pollIntervalMs = options?.pollIntervalMs ?? 0;
  if (pollIntervalMs > 0) {
    pollTimer = window.setInterval(() => {
      if (!document.hidden) runFetch(0);
    }, pollIntervalMs);
  }

  const onVisibleOrFocus = () => {
    if (!document.hidden) runFetch(0);
  };
  document.addEventListener("visibilitychange", onVisibleOrFocus);
  window.addEventListener("focus", onVisibleOrFocus);

  return () => {
    cancelled = true;
    if (followUpTimer !== null) window.clearTimeout(followUpTimer);
    if (pollTimer !== null) window.clearInterval(pollTimer);
    document.removeEventListener("visibilitychange", onVisibleOrFocus);
    window.removeEventListener("focus", onVisibleOrFocus);
  };
}
