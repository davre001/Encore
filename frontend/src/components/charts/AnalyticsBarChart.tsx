"use client";

import type { ReactNode } from "react";
import { useMemo } from "react";
import {
  BarChartInteractive,
  type BarChartDatum,
} from "@/components/ui/tanstack-charts-bar-interactive";
import type { AnalyticsRange } from "@/components/charts/WeeklyPostsChart";
import {
  getCalendarPeriod,
  getMonthDays,
  getPeriodMonths,
  getWeekDays,
} from "@/lib/analyticsPeriods";
import type { AnalyticsPostItem } from "@/types";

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
  if (range === "week" || range === "month") {
    const days = range === "week" ? getWeekDays() : getMonthDays();
    const buckets = days.map((date) => ({
      key: dayKey(date),
      datum: { date, primary: 0, secondary: 0 },
    }));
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

  const buckets = getPeriodMonths(range).map((date) => ({
    key: monthKey(date),
    datum: { date, primary: 0, secondary: 0 },
  }));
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
  height = 280,
  headerAction,
  className,
}: {
  posts: AnalyticsPostItem[];
  range: AnalyticsRange;
  title?: string;
  description?: string;
  height?: number;
  headerAction?: ReactNode;
  className?: string;
}) {
  const data = useMemo(() => buildBarSeries(posts, range), [posts, range]);
  const periodDescription = useMemo(() => getCalendarPeriod(range).description, [range]);

  return (
    <BarChartInteractive
      title={title}
      description={description ?? periodDescription}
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
      height={height}
      headerAction={headerAction}
      className={className}
      emptyMessage="No Shorts published in this period yet."
    />
  );
}
