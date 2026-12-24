"use client";

import type { ReactNode } from "react";
import { useMemo } from "react";
import {
  BarChartInteractive,
  type BarChartDatum,
} from "@/components/ui/tanstack-charts-bar-interactive";
import type { AnalyticsRange } from "@/components/charts/WeeklyPostsChart";
import type { AnalyticsPostItem } from "@/types";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

const RANGE_DESCRIPTIONS: Record<AnalyticsRange, string> = {
  week: "Showing total views and uploads for the last 7 days",
  month: "Showing total views and uploads for the last 30 days",
  "6m": "Showing total views and uploads for the past 6 months",
  year: "Showing total views and uploads for the past 12 months",
};

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function buildBarSeries(
  posts: AnalyticsPostItem[],
  range: AnalyticsRange,
): BarChartDatum[] {
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  if (range === "week" || range === "month") {
    const days = range === "week" ? 7 : 30;
    const buckets = Array.from({ length: days }, (_, i) => {
      const date = new Date(now);
      date.setDate(now.getDate() - (days - 1 - i));
      return { key: dayKey(date), datum: { date, primary: 0, secondary: 0 } };
    });
    const map = new Map(buckets.map((b) => [b.key, b.datum]));

    for (const post of posts) {
      if (!post.publishedAt) continue;
      const target = map.get(dayKey(new Date(post.publishedAt)));
      if (!target) continue;
      target.primary += post.views;
      target.secondary += 1;
    }

    return buckets.map((b) => b.datum);
  }

  if (range === "6m") {
    const bucketCount = 26;
    const endMs = now.getTime() + DAY_MS;
    const startMs = endMs - bucketCount * WEEK_MS;
    const buckets: BarChartDatum[] = Array.from({ length: bucketCount }, (_, i) => ({
      date: new Date(startMs + i * WEEK_MS),
      primary: 0,
      secondary: 0,
    }));

    for (const post of posts) {
      if (!post.publishedAt || post.publishedAt < startMs || post.publishedAt >= endMs) {
        continue;
      }
      const idx = Math.min(
        bucketCount - 1,
        Math.floor((post.publishedAt - startMs) / WEEK_MS),
      );
      buckets[idx].primary += post.views;
      buckets[idx].secondary += 1;
    }

    return buckets;
  }

  const monthsCount = 12;
  const buckets = Array.from({ length: monthsCount }, (_, i) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (monthsCount - 1 - i), 1);
    return { key: monthKey(date), datum: { date, primary: 0, secondary: 0 } };
  });
  const map = new Map(buckets.map((b) => [b.key, b.datum]));

  for (const post of posts) {
    if (!post.publishedAt) continue;
    const target = map.get(monthKey(new Date(post.publishedAt)));
    if (!target) continue;
    target.primary += post.views;
    target.secondary += 1;
  }

  return buckets.map((b) => b.datum);
}

export default function AnalyticsBarChart({
  posts,
  range,
  title = "YouTube Shorts Activity",
  description,
  median,
  height = 280,
  headerAction,
  className,
}: {
  posts: AnalyticsPostItem[];
  range: AnalyticsRange;
  title?: string;
  description?: string;
  median?: number;
  height?: number;
  headerAction?: ReactNode;
  className?: string;
}) {
  const data = useMemo(() => buildBarSeries(posts, range), [posts, range]);

  return (
    <BarChartInteractive
      title={title}
      description={description ?? RANGE_DESCRIPTIONS[range]}
      data={data}
      primaryTab={{
        label: "Views",
        legendLabel: "Total Views",
        color: "var(--chart-1)",
      }}
      secondaryTab={{
        label: "Uploads",
        legendLabel: "Shorts Uploaded",
        color: "var(--chart-2)",
      }}
      referenceY={median}
      referenceLabel={
        median && median > 0 ? `Median ${median.toLocaleString()}` : undefined
      }
      height={height}
      headerAction={headerAction}
      className={className}
      emptyMessage="No Shorts published in this period yet."
    />
  );
}
