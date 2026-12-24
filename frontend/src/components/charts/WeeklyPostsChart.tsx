"use client";

import { motion } from "motion/react";
import { DUR, EASE, VIEWPORT } from "@/lib/motion";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import type { AnalyticsPostItem } from "@/types";

export type AnalyticsRange = "week" | "month" | "6m" | "year";

type WeeklyPostsChartProps = {
  posts: AnalyticsPostItem[];
  range?: AnalyticsRange;
  median?: number;
};

type Bucket = {
  key: string;
  label: string;
  tooltipLabel: string;
  views: number;
  count: number;
};

const W = 520;
const H = 250;
const PAD = { top: 44, right: 16, bottom: 30, left: 44 };

const RANGE_PILL: Record<AnalyticsRange, string> = {
  week: "Last 7 days",
  month: "Last 30 days",
  "6m": "Past 6 months",
  year: "Past year",
};

function niceMax(value: number) {
  if (value <= 0) return 10;
  const step = Math.max(1, Math.pow(10, Math.floor(Math.log10(value))) / 2);
  return Math.ceil(value / step) * step;
}

function short(value: number) {
  return value >= 1000 ? `${Math.round(value / 100) / 10}k` : `${value}`;
}

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function buildBuckets(posts: AnalyticsPostItem[], range: AnalyticsRange): Bucket[] {
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  if (range === "week") {
    const buckets: Bucket[] = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(now);
      d.setDate(now.getDate() - (6 - i));
      return {
        key: dayKey(d),
        label: d.toLocaleDateString("en-US", { weekday: "short" }),
        tooltipLabel: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
        views: 0,
        count: 0,
      };
    });
    const byKey = new Map(buckets.map((b) => [b.key, b]));
    for (const post of posts) {
      if (!post.publishedAt) continue;
      const bucket = byKey.get(dayKey(new Date(post.publishedAt)));
      if (!bucket) continue;
      bucket.views += post.views;
      bucket.count += 1;
    }
    return buckets;
  }

  if (range === "month") {
    // 5 rolling 6-day buckets covering the last 30 days
    const bucketCount = 5;
    const spanDays = 6;
    const endMs = now.getTime() + 24 * 60 * 60 * 1000;
    const startMs = endMs - bucketCount * spanDays * 24 * 60 * 60 * 1000;
    const buckets: Bucket[] = Array.from({ length: bucketCount }, (_, i) => {
      const bStart = new Date(startMs + i * spanDays * 24 * 60 * 60 * 1000);
      const bEnd = new Date(startMs + (i + 1) * spanDays * 24 * 60 * 60 * 1000 - 1);
      const startLabel = bStart.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const endLabel = bEnd.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      return {
        key: `m-${i}`,
        label: startLabel,
        tooltipLabel: `${startLabel} – ${endLabel}`,
        views: 0,
        count: 0,
      };
    });
    for (const post of posts) {
      if (!post.publishedAt) continue;
      if (post.publishedAt < startMs || post.publishedAt >= endMs) continue;
      const idx = Math.min(
        bucketCount - 1,
        Math.floor((post.publishedAt - startMs) / (spanDays * 24 * 60 * 60 * 1000)),
      );
      buckets[idx].views += post.views;
      buckets[idx].count += 1;
    }
    return buckets;
  }

  const monthsCount = range === "6m" ? 6 : 12;
  const buckets: Bucket[] = Array.from({ length: monthsCount }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (monthsCount - 1 - i), 1);
    return {
      key: monthKey(d),
      label: d.toLocaleDateString("en-US", { month: "short" }),
      tooltipLabel: d.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      views: 0,
      count: 0,
    };
  });
  const byKey = new Map(buckets.map((b) => [b.key, b]));
  for (const post of posts) {
    if (!post.publishedAt) continue;
    const bucket = byKey.get(monthKey(new Date(post.publishedAt)));
    if (!bucket) continue;
    bucket.views += post.views;
    bucket.count += 1;
  }
  return buckets;
}

/**
 * YouTube Shorts activity chart over the selected window (week, month, 6 months, or year),
 * aggregated directly from each video's real YouTube publishedAt timestamp.
 */
export default function WeeklyPostsChart({
  posts,
  range = "week",
  median,
}: WeeklyPostsChartProps) {
  const reduced = useReducedMotionSafe();
  const buckets = buildBuckets(posts, range);
  const totalPosts = buckets.reduce((sum, b) => sum + b.count, 0);
  const totalViews = buckets.reduce((sum, b) => sum + b.views, 0);

  if (totalPosts === 0) {
    return (
      <div
        className="chart-empty"
        style={{
          padding: "54px 24px",
          textAlign: "center",
          color: "var(--text-muted, #888)",
        }}
      >
        <p style={{ fontWeight: 500, fontSize: "0.95rem" }}>
          No YouTube uploads in {RANGE_PILL[range].toLowerCase()}
        </p>
        <p style={{ fontSize: "0.85rem", marginTop: 6, opacity: 0.8 }}>
          Try a wider time range or publish a Short from the editor.
        </p>
      </div>
    );
  }

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const baseY = PAD.top + plotH;
  const top = niceMax(Math.max(...buckets.map((b) => b.views), median ?? 0));

  const band = plotW / buckets.length;
  const barW = Math.min(band * 0.54, 42);

  const bars = buckets.map((bucket, index) => {
    const barH = bucket.views > 0 ? Math.max(4, (bucket.views / top) * plotH) : 0;
    return {
      ...bucket,
      x: PAD.left + band * (index + 0.5) - barW / 2,
      y: baseY - barH,
      h: barH,
    };
  });

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => ({
    value: top * fraction,
    y: baseY - fraction * plotH,
  }));

  return (
    <svg
      className="chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${totalPosts} YouTube Shorts in ${RANGE_PILL[range]} with ${totalViews.toLocaleString()} total views`}
    >
      {ticks.map((tick) => (
        <g key={tick.value}>
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={tick.y}
            y2={tick.y}
            className="chart__grid"
          />
          <text
            x={PAD.left - 10}
            y={tick.y + 4}
            className="chart__tick"
            textAnchor="end"
          >
            {short(Math.round(tick.value))}
          </text>
        </g>
      ))}

      {bars.map((bar, index) => (
        <g key={bar.key}>
          {bar.h > 0 ? (
            <motion.rect
              x={bar.x}
              width={barW}
              rx={6}
              className="bar is-hit"
              initial={reduced ? { y: bar.y, height: bar.h } : { y: baseY, height: 0 }}
              whileInView={{ y: bar.y, height: bar.h }}
              viewport={VIEWPORT}
              transition={{ duration: DUR.base, ease: EASE, delay: 0.06 + index * 0.04 }}
            >
              <title>
                {`${bar.tooltipLabel}: ${bar.count} Short${bar.count === 1 ? "" : "s"}, ${bar.views.toLocaleString()} views`}
              </title>
            </motion.rect>
          ) : null}
          {bar.count > 0 ? (
            <text
              x={bar.x + barW / 2}
              y={Math.max(PAD.top + 8, bar.y - 6)}
              className="chart__tick"
              textAnchor="middle"
            >
              {bar.count}
            </text>
          ) : null}
        </g>
      ))}

      {bars.map((bar) => (
        <text
          key={`label-${bar.key}`}
          x={bar.x + barW / 2}
          y={H - 8}
          className="chart__tick"
          textAnchor="middle"
        >
          {bar.label}
        </text>
      ))}

      {typeof median === "number" && median > 0 ? (
        <>
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={baseY - (median / top) * plotH}
            y2={baseY - (median / top) * plotH}
            className="chart__median"
          />
          <text
            x={W - PAD.right}
            y={baseY - (median / top) * plotH - 7}
            className="chart__tick"
            textAnchor="end"
          >
            median {short(median)}
          </text>
        </>
      ) : null}

      <g className="chart__pill">
        <rect x={PAD.left + 4} y={6} width={178} height={42} rx={10} />
        <text x={PAD.left + 16} y={23} className="chart__pill-label">
          {RANGE_PILL[range]}
        </text>
        <text x={PAD.left + 16} y={40} className="chart__pill-value">
          {totalPosts} {totalPosts === 1 ? "Short" : "Shorts"} · {totalViews.toLocaleString()} views
        </text>
      </g>
    </svg>
  );
}
