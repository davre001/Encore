import * as api from "@/api/client";
import type { AnalyticsData } from "@/types";

const keyFor = (userId?: string | null) => `encore.analytics.cache.${userId ?? "anon"}`;

/** The last analytics this user saw, so a page never starts from a blank 0. */
export function readCachedAnalytics(userId?: string | null): AnalyticsData | null {
  try {
    const raw = window.localStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AnalyticsData;
    return parsed?.summary ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Load analytics for a page. Shows the cached numbers straight away, then
 * fetches fresh ones, retrying a few times because the endpoint can be slow or
 * fail transiently. Returns a cancel function.
 */
export function loadAnalytics(
  userId: string | null | undefined,
  onData: (data: AnalyticsData) => void,
): () => void {
  let cancelled = false;
  const cached = readCachedAnalytics(userId);
  if (cached) onData(cached);

  const attemptLoad = (attempt: number) => {
    api
      .getAnalytics()
      .then((data) => {
        if (cancelled || !data || !data.summary) return;
        onData(data);
        try {
          window.localStorage.setItem(keyFor(userId), JSON.stringify(data));
        } catch {
          /* storage full or unavailable */
        }
      })
      .catch(() => {
        if (cancelled || attempt >= 3) return;
        window.setTimeout(() => attemptLoad(attempt + 1), 3000 * (attempt + 1));
      });
  };
  attemptLoad(0);

  return () => {
    cancelled = true;
  };
}
