import * as api from "@/api/client";
import type { AnalyticsData } from "@/types";

const keyFor = (userId?: string | null) => `encore.analytics.cache.${userId ?? "anon"}`;

const memoryCache = new Map<string, AnalyticsData>();
const inFlight = new Map<string, Promise<{ data: AnalyticsData; refreshing: boolean }>>();

/** The last analytics this user saw, so a page never starts from a blank 0. */
export function readCachedAnalytics(userId?: string | null): AnalyticsData | null {
  const key = keyFor(userId);
  const mem = memoryCache.get(key);
  if (mem?.summary) return mem;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AnalyticsData;
    if (parsed?.summary) {
      memoryCache.set(key, parsed);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedAnalytics(userId: string | null | undefined, data: AnalyticsData): void {
  const key = keyFor(userId);
  memoryCache.set(key, data);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    /* storage full or unavailable */
  }
}

function fetchAnalyticsDeduped(
  userId?: string | null,
): Promise<{ data: AnalyticsData; refreshing: boolean }> {
  const key = keyFor(userId);
  const existing = inFlight.get(key);
  if (existing) return existing;

  const promise = api
    .getAnalyticsWithMeta()
    .then((result) => {
      if (result?.data?.summary) {
        writeCachedAnalytics(userId, result.data);
      }
      return result;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}

/** Warm the analytics cache in the background as soon as auth is ready. */
export function prefetchAnalytics(userId?: string | null): void {
  if (typeof window === "undefined" || !userId) return;
  void fetchAnalyticsDeduped(userId).catch(() => {});
}

/**
 * Load analytics for a page. Shows the cached numbers straight away, then
 * fetches fresh ones (and follows up once if the backend is refreshing live
 * YouTube stats in the background). Returns a cancel function.
 */
export function loadAnalytics(
  userId: string | null | undefined,
  onData: (data: AnalyticsData) => void,
  options?: { pollIntervalMs?: number },
): () => void {
  let cancelled = false;
  let timerId: number | null = null;
  let pollId: number | null = null;

  const cached = readCachedAnalytics(userId);
  if (cached) onData(cached);

  const attemptLoad = (attempt: number, allowFollowUp: boolean) => {
    fetchAnalyticsDeduped(userId)
      .then(({ data, refreshing }) => {
        if (cancelled || !data || !data.summary) return;
        onData(data);
        if (refreshing && allowFollowUp) {
          timerId = window.setTimeout(() => {
            if (!cancelled) attemptLoad(0, false);
          }, 2000);
        }
      })
      .catch(() => {
        if (cancelled || attempt >= 3) return;
        timerId = window.setTimeout(
          () => attemptLoad(attempt + 1, allowFollowUp),
          800 * (attempt + 1),
        );
      });
  };
  attemptLoad(0, true);

  const pollIntervalMs = options?.pollIntervalMs ?? 0;
  let lastFocusFetchAt = Date.now();
  const maybeFocusFetch = () => {
    const now = Date.now();
    if (cancelled || now - lastFocusFetchAt < 15_000) return;
    lastFocusFetchAt = now;
    attemptLoad(0, true);
  };
  const onFocus = () => maybeFocusFetch();
  const onVisibility = () => {
    if (document.visibilityState === "visible") {
      maybeFocusFetch();
    }
  };

  if (pollIntervalMs > 0) {
    pollId = window.setInterval(() => {
      if (!cancelled && document.visibilityState === "visible") {
        attemptLoad(0, true);
      }
    }, pollIntervalMs);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
  }

  return () => {
    cancelled = true;
    if (timerId !== null) window.clearTimeout(timerId);
    if (pollId !== null) window.clearInterval(pollId);
    if (pollIntervalMs > 0) {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    }
  };
}
