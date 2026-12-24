"use client";

import { motion } from "motion/react";
import { DUR, EASE, VIEWPORT } from "@/lib/motion";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import type { AnalyticsPostItem } from "@/types";

type WeeklyPostsChartProps = {
  posts: AnalyticsPostItem[];
};

const W = 520;
const H = 250;
const PAD = { top: 44, right: 16, bottom: 30, left: 44 };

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

/**
 * Last 7 days of YouTube Shorts activity — daily YouTube views and upload
 * counts derived directly from each video's publishedAt timestamp.
 */
export default function WeeklyPostsChart({ posts }: WeeklyPostsChartProps) {
  const reduced = useReducedMotionSafe();

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const buckets = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (6 - i));
    return {
      key: dayKey(d),
      label: d.toLocaleDateString("en-US", { weekday: "short" }),
      dateLabel: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      views: 0,
      count: 0,
      titles: [] as string[],
    };
  });

  const byKey = new Map(buckets.map((b) => [b.key, b]));
  for (const post of posts) {
    if (!post.publishedAt) continue;
    const key = dayKey(new Date(post.publishedAt));
    const bucket = byKey.get(key);
    if (!bucket) continue;
    bucket.views += post.views;
    bucket.count += 1;
    bucket.titles.push(post.title);
  }

  const totalPosts = buckets.reduce((sum, b) => sum + b.count, 0);
  const totalViews = buckets.reduce((sum, b) => sum + b.views, 0);

  if (posts.length === 0) {
    return (
      <div
        className="chart-empty"
        style={{
          padding: "54px 24px",
          textAlign: "center",
          color: "var(--text-muted, #888)",
        }}
      >
        <p style={{ fontWeight: 500, fontSize: "0.95rem" }}>No YouTube uploads yet</p>
        <p style={{ fontSize: "0.85rem", marginTop: 6, opacity: 0.8 }}>
          Publish a Short from the editor to track daily YouTube views here.
        </p>
      </div>
    );
  }

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const baseY = PAD.top + plotH;
  const top = niceMax(Math.max(...buckets.map((b) => b.views), 0));

  const band = plotW / buckets.length;
  const barW = Math.min(band * 0.52, 42);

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
      aria-label={`${totalPosts} YouTube Shorts posted in the last 7 days with ${totalViews.toLocaleString()} total views`}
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
              transition={{ duration: DUR.base, ease: EASE, delay: 0.08 + index * 0.05 }}
            >
              <title>
                {`${bar.dateLabel}: ${bar.count} Short${bar.count === 1 ? "" : "s"}, ${bar.views.toLocaleString()} views`}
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

      <g className="chart__pill">
        <rect x={PAD.left + 4} y={6} width={166} height={42} rx={10} />
        <text x={PAD.left + 16} y={23} className="chart__pill-label">
          Last 7 days
        </text>
        <text x={PAD.left + 16} y={40} className="chart__pill-value">
          {totalPosts} {totalPosts === 1 ? "Short" : "Shorts"} · {totalViews.toLocaleString()} views
        </text>
      </g>
    </svg>
  );
}
