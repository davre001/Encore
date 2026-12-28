import type { AnalyticsRange } from "@/components/charts/WeeklyPostsChart";
import { getCalendarPeriod } from "@/lib/analyticsPeriods";
import type { AnalyticsPostItem } from "@/types";

export type DeltaDirection = "up" | "down" | "flat";

export type DeltaResult = {
  pct: number;
  direction: DeltaDirection;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function resolveBounds(
  rangeOrDays: AnalyticsRange | number,
  nowMs: number,
): { curStart: number; curEnd: number; prevStart: number; prevEnd: number; windowMs: number } {
  if (typeof rangeOrDays === "string") {
    const p = getCalendarPeriod(rangeOrDays, nowMs);
    return {
      curStart: p.startMs,
      curEnd: p.endMs,
      prevStart: p.prevStartMs,
      prevEnd: p.prevEndMs,
      windowMs: Math.max(DAY_MS, p.endMs - p.startMs),
    };
  }
  const windowMs = rangeOrDays * DAY_MS;
  const curStart = nowMs - windowMs;
  return {
    curStart,
    curEnd: nowMs + 1,
    prevStart: curStart - windowMs,
    prevEnd: curStart,
    windowMs,
  };
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function directionFromDiff(diff: number): DeltaDirection {
  if (diff > 0.05) return "up";
  if (diff < -0.05) return "down";
  return "flat";
}

function ratioDelta(current: number, baseline: number): DeltaResult {
  if (baseline > 0) {
    const change = ((current - baseline) / baseline) * 100;
    return { pct: Math.abs(change), direction: directionFromDiff(change) };
  }
  return {
    pct: current > 0 ? 100 : 0,
    direction: current > 0 ? "up" : "flat",
  };
}

function hitRateOf(list: AnalyticsPostItem[]): { rate: number; concluded: number } {
  const concluded = list.filter((p) => p.verdict !== "pending");
  if (concluded.length === 0) return { rate: 0, concluded: 0 };
  const hits = concluded.filter((p) => p.verdict === "hit").length;
  return { rate: (hits / concluded.length) * 100, concluded: concluded.length };
}

export function formatDeltaPct(delta: DeltaResult): string {
  if (delta.direction === "up") return `+${delta.pct.toFixed(1)}%`;
  if (delta.direction === "down") return `-${delta.pct.toFixed(1)}%`;
  return "0.0%";
}

export function computeCountDelta(
  items: Array<{ ts: number; value: number }>,
  rangeOrDays: AnalyticsRange | number,
  nowMs: number,
): DeltaResult {
  const { curStart, curEnd, prevStart, prevEnd, windowMs } = resolveBounds(rangeOrDays, nowMs);

  const currentItems = items.filter((item) => item.ts >= curStart && item.ts < curEnd);
  const previousItems = items.filter((item) => item.ts >= prevStart && item.ts < prevEnd);
  const olderItems = items.filter((item) => item.ts > 0 && item.ts < curStart);

  const curSum = currentItems.reduce((sum, item) => sum + item.value, 0);
  const prevSum = previousItems.reduce((sum, item) => sum + item.value, 0);

  // Tier 1: Immediately prior period
  if (previousItems.length > 0 && prevSum > 0) {
    return ratioDelta(curSum, prevSum);
  }

  // Tier 2: Historical per-period average
  if (olderItems.length > 0) {
    const earliestOlder = olderItems.reduce(
      (minTs, item) => Math.min(minTs, item.ts),
      olderItems[0].ts,
    );
    const elapsedPeriods = Math.max(1, (curStart - earliestOlder) / windowMs);
    const olderSum = olderItems.reduce((sum, item) => sum + item.value, 0);
    const avg = olderSum / elapsedPeriods;
    if (avg > 0) {
      return ratioDelta(curSum, avg);
    }
  }

  // Tier 3: Earlier vs recent half within the current window
  if (currentItems.length >= 2) {
    const sorted = [...currentItems].sort((a, b) => a.ts - b.ts);
    const splitIdx = Math.floor(sorted.length / 2);
    const earlierSum = sorted.slice(0, splitIdx).reduce((sum, item) => sum + item.value, 0);
    const recentSum = sorted.slice(splitIdx).reduce((sum, item) => sum + item.value, 0);
    if (earlierSum > 0) {
      return ratioDelta(recentSum, earlierSum);
    }
  }

  // Tier 4: Fallback when no baseline exists yet
  return ratioDelta(curSum, 0);
}

export function computeHitRateDelta(
  posts: AnalyticsPostItem[],
  rangeOrDays: AnalyticsRange | number,
  nowMs: number,
): DeltaResult {
  const { curStart, curEnd, prevStart, prevEnd } = resolveBounds(rangeOrDays, nowMs);

  const currentPosts = posts.filter((p) => {
    const ts = p.publishedAt ?? 0;
    return ts >= curStart && ts < curEnd;
  });
  const previousPosts = posts.filter((p) => {
    const ts = p.publishedAt ?? 0;
    return ts >= prevStart && ts < prevEnd;
  });
  const olderPosts = posts.filter((p) => {
    const ts = p.publishedAt ?? 0;
    return ts > 0 && ts < curStart;
  });

  const cur = hitRateOf(currentPosts);
  const prev = hitRateOf(previousPosts);
  const older = hitRateOf(olderPosts);

  // Tier 1: Immediately prior period
  if (previousPosts.length > 0 && prev.concluded > 0) {
    const diff = cur.rate - prev.rate;
    return { pct: Math.abs(diff), direction: directionFromDiff(diff) };
  }

  // Tier 2: Historical older concluded posts
  if (older.concluded > 0) {
    const diff = cur.rate - older.rate;
    return { pct: Math.abs(diff), direction: directionFromDiff(diff) };
  }

  // Tier 3: Earlier vs recent half of concluded posts
  const concludedSorted = posts
    .filter((p) => p.verdict !== "pending")
    .sort((a, b) => (a.publishedAt ?? 0) - (b.publishedAt ?? 0));
  if (concludedSorted.length >= 2) {
    const splitIdx = Math.floor(concludedSorted.length / 2);
    const earlier = hitRateOf(concludedSorted.slice(0, splitIdx));
    const recent = hitRateOf(concludedSorted.slice(splitIdx));
    if (earlier.concluded > 0) {
      const diff = recent.rate - earlier.rate;
      return { pct: Math.abs(diff), direction: directionFromDiff(diff) };
    }
  }

  // Tier 4: Fallback
  return { pct: 0, direction: "flat" };
}

export function computeMedianDelta(
  posts: AnalyticsPostItem[],
  rangeOrDays: AnalyticsRange | number,
  nowMs: number,
): DeltaResult {
  const { curStart, curEnd, prevStart, prevEnd } = resolveBounds(rangeOrDays, nowMs);

  const currentPosts = posts.filter((p) => {
    const ts = p.publishedAt ?? 0;
    return ts >= curStart && ts < curEnd;
  });
  const previousPosts = posts.filter((p) => {
    const ts = p.publishedAt ?? 0;
    return ts >= prevStart && ts < prevEnd;
  });
  const olderPosts = posts.filter((p) => {
    const ts = p.publishedAt ?? 0;
    return ts > 0 && ts < curStart;
  });

  const curMedian = medianOf(currentPosts.map((p) => p.views));
  const prevMedian = medianOf(previousPosts.map((p) => p.views));

  // Tier 1: Immediately prior period
  if (previousPosts.length > 0 && prevMedian > 0) {
    return ratioDelta(curMedian, prevMedian);
  }

  // Tier 2: Historical older posts median
  if (olderPosts.length > 0) {
    const olderMedian = medianOf(olderPosts.map((p) => p.views));
    if (olderMedian > 0) {
      return ratioDelta(curMedian, olderMedian);
    }
  }

  // Tier 3: Earlier vs recent half sorted by publishedAt
  const sorted = [...posts].sort((a, b) => (a.publishedAt ?? 0) - (b.publishedAt ?? 0));
  if (sorted.length >= 2) {
    const splitIdx = Math.floor(sorted.length / 2);
    const earlierMedian = medianOf(sorted.slice(0, splitIdx).map((p) => p.views));
    const recentMedian = medianOf(sorted.slice(splitIdx).map((p) => p.views));
    if (earlierMedian > 0) {
      return ratioDelta(recentMedian, earlierMedian);
    }
  }

  // Tier 4: Fallback
  return ratioDelta(curMedian, 0);
}
