import { loadProjects, type Project } from "./mockProjects";
import type { AnalyticsPostItem } from "@/types";

export const REVIEW_WINDOW_MS = 24 * 60 * 60 * 1000;

export type HistoryCategory = "posted" | "draft";
export type HistoryFilter = "all" | "hit" | "mid" | "flop" | "pending" | "draft";

export type HistoryItem = {
  id: string;
  title: string;
  source: string;
  category: HistoryCategory;
  /** Human-readable state shown in the pill (hit/mid/flop, "Review in ...", or "draft"). */
  status: string;
  updatedAt: number;
  median: number;
  views?: number;
  verdict?: "hit" | "mid" | "flop" | "pending";
  hook?: string;
  url?: string;
  clips?: number;
  range?: string;
  publishedAt?: number | null;
  reviewReadyAt?: number | null;
};

const OVERRIDES_KEY = "encore.historyOverrides";

export type HistoryOverrides = {
  hidden: string[];
  renamed: Record<string, string>;
};

export const emptyOverrides: HistoryOverrides = { hidden: [], renamed: {} };

export function loadOverrides(): HistoryOverrides {
  if (typeof window === "undefined") return emptyOverrides;
  try {
    const raw = localStorage.getItem(OVERRIDES_KEY);
    if (!raw) return emptyOverrides;
    const parsed = JSON.parse(raw) as Partial<HistoryOverrides>;
    return { hidden: parsed.hidden ?? [], renamed: parsed.renamed ?? {} };
  } catch {
    return emptyOverrides;
  }
}

export function saveOverrides(next: HistoryOverrides) {
  localStorage.setItem(OVERRIDES_KEY, JSON.stringify(next));
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Conclude a mature (24h+) post as hit, mid, or flop so no post past 24 hours
 * is left sitting as just "posted" without a verdict.
 */
function concludeVerdict(views: number, median: number): "hit" | "mid" | "flop" {
  if (views <= 0) return "flop";
  const ref = median > 0 ? median : 4100;
  if (views >= ref * 2) return "hit";
  if (views < ref * 0.4) return "flop";
  return "mid";
}

export function formatReviewCountdown(reviewReadyAt: number, nowMs: number): string {
  const remaining = Math.max(0, reviewReadyAt - nowMs);
  const totalMins = Math.ceil(remaining / 60_000);
  if (totalMins <= 1) return "Review in <1m";
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours <= 0) return `Review in ${mins}m`;
  if (mins === 0) return `Review in ${hours}h`;
  return `Review in ${hours}h ${mins}m`;
}

/**
 * One list spanning everything a creator has made: published Shorts (with 24h
 * review countdown or concluded hit/mid/flop verdict) and projects still in draft.
 */
export function buildHistory(
  projects: Project[] = loadProjects(),
  overrides: HistoryOverrides = emptyOverrides,
  liveMedian?: number,
  nowMs: number = Date.now(),
  analyticsPosts: AnalyticsPostItem[] = [],
  reviewWindowHours: number = 24,
): HistoryItem[] {
  const reviewWindowMs = reviewWindowHours * 60 * 60 * 1000;
  const postedViews = analyticsPosts.length > 0
    ? analyticsPosts.map((p) => Number(p.views || 0))
    : projects
        .filter((p) => p.url && p.views !== undefined && p.views !== null)
        .map((p) => Number(p.views));
  const median =
    typeof liveMedian === "number" && liveMedian > 0
      ? liveMedian
      : computeMedian(postedViews);

  // Deduplicate posted projects that point to the same YouTube URL (keep the
  // most recently updated project row) so one YouTube upload is never counted
  // twice in History.
  const dedupedProjects: Project[] = [];
  const seenPostedUrls = new Set<string>();
  const sortedProjects = [...projects].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const project of sortedProjects) {
    const cleanUrl = project.url?.trim() || "";
    if (cleanUrl) {
      if (seenPostedUrls.has(cleanUrl)) continue;
      seenPostedUrls.add(cleanUrl);
    }
    dedupedProjects.push(project);
  }

  const rows: HistoryItem[] = dedupedProjects.map((project) => {
    // Only a project with a real published URL is posted. Unfinished, quitted,
    // or draft projects (even if they carry a stale null verdict or 0 views)
    // must ALWAYS stay drafts and NEVER be graded as flop/mid/hit.
    const isVerifiedPosted = Boolean(project.url && project.url.trim().length > 0);

    const clipLabel =
      project.clips === 1 ? "1 clip cut" : `${project.clips} clips cut`;

    if (isVerifiedPosted) {
      const publishedAt = project.publishedAt ?? project.updatedAt;
      const reviewReadyAt =
        project.reviewReadyAt ??
        (publishedAt ? publishedAt + reviewWindowMs : null);
      const under24h =
        project.verdict === "pending" ||
        (reviewReadyAt !== null && nowMs < reviewReadyAt);

      if (under24h && reviewReadyAt) {
        return {
          id: project.id,
          title: project.name,
          source: clipLabel,
          category: "posted",
          status: formatReviewCountdown(reviewReadyAt, nowMs),
          updatedAt: publishedAt ?? project.updatedAt,
          median,
          views: project.views ?? 0,
          verdict: "pending",
          url: project.url,
          clips: project.clips,
          publishedAt,
          reviewReadyAt,
        };
      }

      const views = project.views ?? 0;
      const concluded: "hit" | "mid" | "flop" =
        project.verdict === "hit" ||
        project.verdict === "mid" ||
        project.verdict === "flop"
          ? project.verdict
          : concludeVerdict(views, median);

      return {
        id: project.id,
        title: project.name,
        source: clipLabel,
        category: "posted",
        status: concluded,
        updatedAt: publishedAt ?? project.updatedAt,
        median,
        views,
        verdict: concluded,
        url: project.url,
        clips: project.clips,
        publishedAt,
        reviewReadyAt: null,
      };
    }

    return {
      id: project.id,
      title: project.name,
      source: clipLabel,
      category: "draft",
      status: "draft",
      updatedAt: project.updatedAt,
      median,
      clips: project.clips,
    };
  });

  // Include any live YouTube uploads from /api/analytics that don't have a
  // matching Project row, so History's uploaded count always equals Analytics.
  for (const post of analyticsPosts) {
    const cleanUrl = post.url?.trim() || "";
    if (cleanUrl && seenPostedUrls.has(cleanUrl)) continue;
    if (cleanUrl) seenPostedUrls.add(cleanUrl);

    const publishedAt = post.publishedAt ?? nowMs;
    const reviewReadyAt =
      post.reviewReadyAt ??
      (publishedAt ? publishedAt + reviewWindowMs : null);
    const under24h =
      post.verdict === "pending" ||
      (reviewReadyAt !== null && nowMs < reviewReadyAt);

    if (under24h && reviewReadyAt) {
      rows.push({
        id: post.id,
        title: post.title,
        source: "YouTube Short",
        category: "posted",
        status: formatReviewCountdown(reviewReadyAt, nowMs),
        updatedAt: publishedAt,
        median,
        views: post.views,
        verdict: "pending",
        url: cleanUrl || undefined,
        publishedAt,
        reviewReadyAt,
      });
    } else {
      const concluded: "hit" | "mid" | "flop" =
        post.verdict === "hit" ||
        post.verdict === "mid" ||
        post.verdict === "flop"
          ? post.verdict
          : concludeVerdict(post.views, median);
      rows.push({
        id: post.id,
        title: post.title,
        source: "YouTube Short",
        category: "posted",
        status: concluded,
        updatedAt: publishedAt,
        median,
        views: post.views,
        verdict: concluded,
        url: cleanUrl || undefined,
        publishedAt,
        reviewReadyAt: null,
      });
    }
  }

  return rows
    .filter((item) => !overrides.hidden.includes(item.id))
    .map((item) =>
      overrides.renamed[item.id]
        ? { ...item, title: overrides.renamed[item.id] }
        : item,
    );
}

export type Diagnosis = {
  reasons: string[];
  suggestions: string[];
  watchedVideo?: boolean;
};

/**
 * Fallback diagnosis when the AI endpoint is unavailable — strictly derived
 * from real YouTube numbers (never mock data).
 */
export function diagnoseFlop(
  item: HistoryItem,
  all: HistoryItem[],
): Diagnosis | null {
  if ((item.verdict !== "flop" && item.verdict !== "mid") || item.views === undefined) {
    return null;
  }

  const isMid = item.verdict === "mid";
  const reasons: string[] = [];
  const suggestions: string[] = [];

  if (item.median > 0) {
    const share = Math.round((item.views / item.median) * 100);
    reasons.push(
      isMid
        ? `Reached ${item.views.toLocaleString()} views (${share}% of your ${item.median.toLocaleString()} median), staying in the middle instead of breaking out.`
        : `Reached ${item.views.toLocaleString()} views (${share}% of your ${item.median.toLocaleString()} median).`,
    );
  } else {
    reasons.push(
      isMid
        ? `Recorded ${item.views.toLocaleString()} views after 24 hours, right around your middle range.`
        : `Recorded ${item.views.toLocaleString()} views on YouTube after 24 hours.`,
    );
  }

  if (isMid) {
    reasons.push(
      "The opening hook or mid-clip pacing likely kept steady viewers from rewatching, liking, or sharing.",
    );
  }

  const postedWithViews = all.filter(
    (other) => other.id !== item.id && other.category === "posted" && (other.views ?? 0) > 0,
  );
  if (postedWithViews.length > 0) {
    const strongest = postedWithViews.reduce((top, cur) =>
      (cur.views ?? 0) > (top.views ?? 0) ? cur : top,
    );
    suggestions.push(
      `Compare pacing with your top Short “${strongest.title}” (${(strongest.views ?? 0).toLocaleString()} views).`,
    );
  }

  if (isMid) {
    suggestions.push(
      "Tighten the first 1 to 2 seconds and trim mid-clip pauses so momentum builds to the payoff.",
    );
    suggestions.push(
      "Test a stronger opening caption or visual hook to turn average reach into a hit.",
    );
  } else {
    suggestions.push(
      "Re-open this project in the editor to tighten the first 2 seconds or pick a stronger moment.",
    );
  }

  return { reasons, suggestions };
}

export const CATEGORY_LABEL: Record<HistoryFilter, string> = {
  all: "Everything",
  hit: "Hits",
  mid: "Mid",
  flop: "Flop",
  pending: "Reviewing",
  draft: "Drafts",
};

export type SortKey = "recent" | "views" | "worst";

export const SORT_LABEL: Record<SortKey, string> = {
  recent: "Most recent",
  views: "Most views",
  worst: "Worst first",
};

export function sortHistory(items: HistoryItem[], key: SortKey): HistoryItem[] {
  const sorted = [...items];
  if (key === "recent") {
    return sorted.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  if (key === "views") {
    return sorted.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
  }
  // Worst first: lowest views lead, un-posted items sink to the bottom.
  return sorted.sort(
    (a, b) => (a.views ?? Number.MAX_SAFE_INTEGER) - (b.views ?? Number.MAX_SAFE_INTEGER),
  );
}
