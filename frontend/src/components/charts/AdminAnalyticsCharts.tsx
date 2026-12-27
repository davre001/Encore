"use client";

import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { Line, LineChart, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge-2";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from "@/components/ui/line-charts-6";
import {
  BarChartInteractive,
  type BarChartDatum,
} from "@/components/ui/tanstack-charts-bar-interactive";
import type { AnalyticsRange } from "@/components/charts/WeeklyPostsChart";
import type { AnalyticsPostItem } from "@/types";
import { cn } from "@/lib/utils";

type MetricKey = "views" | "uploads" | "users" | "hitRate";

type Point = {
  label: string;
  tooltipLabel: string;
  views: number;
  uploads: number;
  users: number;
  hits: number;
  concluded: number;
  hitRate: number;
};

type DeltaDirection = "up" | "down" | "flat";

type MetricDef = {
  key: MetricKey;
  label: string;
  value: number;
  baselineLabel: string;
  pct: number;
  direction: DeltaDirection;
  format: (val: number) => string;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

const RANGE_DAYS: Record<AnalyticsRange, number> = {
  week: 7,
  month: 30,
  "6m": 183,
  year: 365,
};

const RANGE_DESCRIPTIONS: Record<AnalyticsRange, string> = {
  week: "Showing platform views and uploads for the last 7 days",
  month: "Showing platform views and uploads for the last 30 days",
  "6m": "Showing platform views and uploads for the past 6 months",
  year: "Showing platform views and uploads for the past 12 months",
};

const chartConfig = {
  views: {
    label: "Views",
    color: "#14b8a6",
  },
  uploads: {
    label: "Uploads",
    color: "#8b5cf6",
  },
  users: {
    label: "New Users",
    color: "#84cc16",
  },
  hitRate: {
    label: "Hit Rate",
    color: "#0ea5e9",
  },
} satisfies ChartConfig;

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function emptyPoint(label: string, tooltipLabel: string): Point {
  return {
    label,
    tooltipLabel,
    views: 0,
    uploads: 0,
    users: 0,
    hits: 0,
    concluded: 0,
    hitRate: 0,
  };
}

function addPost(point: Point, post: AnalyticsPostItem) {
  point.views += post.views;
  point.uploads += 1;
  if (post.verdict !== "pending") {
    point.concluded += 1;
    if (post.verdict === "hit") point.hits += 1;
  }
}

function finalizePoints(points: Point[]): Point[] {
  return points.map((p) => ({
    ...p,
    hitRate: p.concluded > 0 ? Math.round((p.hits / p.concluded) * 100) : 0,
  }));
}

function buildLineSeries(
  posts: AnalyticsPostItem[],
  signups: Array<{ createdAt: number }>,
  range: AnalyticsRange,
): Point[] {
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  if (range === "week") {
    const points = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(now);
      d.setDate(now.getDate() - (6 - i));
      const label = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      return { key: dayKey(d), point: emptyPoint(label, label) };
    });
    const map = new Map(points.map((x) => [x.key, x.point]));
    for (const post of posts) {
      if (!post.publishedAt) continue;
      const target = map.get(dayKey(new Date(post.publishedAt)));
      if (target) addPost(target, post);
    }
    for (const signup of signups) {
      if (!signup.createdAt) continue;
      const target = map.get(dayKey(new Date(signup.createdAt)));
      if (target) target.users += 1;
    }
    return finalizePoints(points.map((x) => x.point));
  }

  if (range === "month") {
    const bucketCount = 10;
    const spanDays = 3;
    const endMs = now.getTime() + DAY_MS;
    const startMs = endMs - bucketCount * spanDays * DAY_MS;
    const points = Array.from({ length: bucketCount }, (_, i) => {
      const bStart = new Date(startMs + i * spanDays * DAY_MS);
      const bEnd = new Date(startMs + (i + 1) * spanDays * DAY_MS - 1);
      const startLabel = bStart.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const endLabel = bEnd.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      return emptyPoint(startLabel, `${startLabel} to ${endLabel}`);
    });
    for (const post of posts) {
      if (!post.publishedAt || post.publishedAt < startMs || post.publishedAt >= endMs) continue;
      const idx = Math.min(
        bucketCount - 1,
        Math.floor((post.publishedAt - startMs) / (spanDays * DAY_MS)),
      );
      addPost(points[idx], post);
    }
    for (const signup of signups) {
      if (!signup.createdAt || signup.createdAt < startMs || signup.createdAt >= endMs) continue;
      const idx = Math.min(
        bucketCount - 1,
        Math.floor((signup.createdAt - startMs) / (spanDays * DAY_MS)),
      );
      points[idx].users += 1;
    }
    return finalizePoints(points);
  }

  const monthsCount = range === "6m" ? 6 : 12;
  const points = Array.from({ length: monthsCount }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (monthsCount - 1 - i), 1);
    const label = d.toLocaleDateString("en-US", { month: "short" });
    const tooltipLabel = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return { key: monthKey(d), point: emptyPoint(label, tooltipLabel) };
  });
  const map = new Map(points.map((x) => [x.key, x.point]));
  for (const post of posts) {
    if (!post.publishedAt) continue;
    const target = map.get(monthKey(new Date(post.publishedAt)));
    if (target) addPost(target, post);
  }
  for (const signup of signups) {
    if (!signup.createdAt) continue;
    const target = map.get(monthKey(new Date(signup.createdAt)));
    if (target) target.users += 1;
  }
  return finalizePoints(points.map((x) => x.point));
}

function summarize(
  list: AnalyticsPostItem[],
  signups: Array<{ createdAt: number }>,
) {
  const views = list.reduce((sum, p) => sum + p.views, 0);
  const uploads = list.length;
  const users = signups.length;
  const concludedList = list.filter((p) => p.verdict !== "pending");
  const concluded = concludedList.length;
  const hits = concludedList.filter((p) => p.verdict === "hit").length;
  const hitRate = concluded > 0 ? Math.round((hits / concluded) * 100) : 0;
  return { views, uploads, users, hitRate, concluded };
}

function computeDelta(
  key: MetricKey,
  current: number,
  baseline: number,
): { pct: number; direction: DeltaDirection } {
  if (key === "hitRate") {
    const diff = current - baseline;
    const direction: DeltaDirection = diff > 0.05 ? "up" : diff < -0.05 ? "down" : "flat";
    return { pct: Math.abs(diff), direction };
  }
  if (baseline > 0) {
    const change = ((current - baseline) / baseline) * 100;
    const direction: DeltaDirection = change > 0.05 ? "up" : change < -0.05 ? "down" : "flat";
    return { pct: Math.abs(change), direction };
  }
  return {
    pct: current > 0 ? 100 : 0,
    direction: current > 0 ? "up" : "flat",
  };
}

type TooltipProps = {
  active?: boolean;
  payload?: Array<{
    dataKey?: string;
    value?: number;
    color?: string;
    payload?: Point;
  }>;
  metrics: MetricDef[];
};

function CustomTooltip({ active, payload, metrics }: TooltipProps) {
  if (!active || !payload?.length) return null;
  const entry = payload[0];
  const metric = metrics.find((m) => m.key === entry.dataKey);
  if (!metric) return null;

  return (
    <div className="min-w-[140px] rounded-lg border border-border bg-popover p-3 shadow-sm shadow-black/20">
      {entry.payload?.tooltipLabel ? (
        <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
          {entry.payload.tooltipLabel}
        </div>
      ) : null}
      <div className="flex items-center gap-2 text-sm">
        <div
          className="size-1.5 rounded-full"
          style={{ backgroundColor: entry.color || chartConfig[metric.key].color }}
        />
        <span className="text-muted-foreground">{metric.label}:</span>
        <span className="font-semibold tabular-nums text-popover-foreground">
          {metric.format(Number(entry.value ?? 0))}
        </span>
      </div>
    </div>
  );
}

export function AdminLineChart({
  posts,
  signups,
  range,
}: {
  posts: AnalyticsPostItem[];
  signups: Array<{ createdAt: number }>;
  range: AnalyticsRange;
}) {
  const [selectedMetric, setSelectedMetric] = useState<MetricKey>("views");

  const { series, metrics } = useMemo(() => {
    const windowMs = RANGE_DAYS[range] * DAY_MS;
    const nowMs = Date.now();
    const curStart = nowMs - windowMs;
    const prevStart = curStart - windowMs;

    const currentPosts = posts.filter((p) => (p.publishedAt ?? 0) >= curStart);
    const previousPosts = posts.filter((p) => {
      const ts = p.publishedAt ?? 0;
      return ts >= prevStart && ts < curStart;
    });

    const currentSignups = signups.filter((s) => s.createdAt >= curStart);
    const previousSignups = signups.filter(
      (s) => s.createdAt >= prevStart && s.createdAt < curStart,
    );

    const cur = summarize(currentPosts, currentSignups);
    const prev = summarize(previousPosts, previousSignups);

    const buildMetric = (
      key: MetricKey,
      label: string,
      format: (val: number) => string,
    ): MetricDef => {
      const value = cur[key];
      const baseline = prev[key];
      const { pct, direction } = computeDelta(key, value, baseline);
      return {
        key,
        label,
        value,
        baselineLabel: `from ${format(baseline)}`,
        pct,
        direction,
        format,
      };
    };

    return {
      series: buildLineSeries(posts, signups, range),
      metrics: [
        buildMetric("views", "Views", (val) => Math.round(val).toLocaleString()),
        buildMetric("uploads", "Uploads", (val) => Math.round(val).toLocaleString()),
        buildMetric("users", "New Users", (val) => Math.round(val).toLocaleString()),
        buildMetric("hitRate", "Hit Rate", (val) => `${Math.round(val)}%`),
      ],
    };
  }, [posts, signups, range]);

  const activeColor = chartConfig[selectedMetric].color;
  const activeMetric = metrics.find((m) => m.key === selectedMetric) ?? metrics[0];

  return (
    <Card className="@container w-full overflow-hidden">
      <CardHeader className="p-0">
        <div className="grid w-full grow @2xl:grid-cols-2 @3xl:grid-cols-4">
          {metrics.map((metric) => {
            const badgeVariant =
              metric.direction === "up"
                ? "success"
                : metric.direction === "down"
                  ? "destructive"
                  : "secondary";

            return (
              <button
                key={metric.key}
                type="button"
                onClick={() => setSelectedMetric(metric.key)}
                className={cn(
                  "flex-1 cursor-pointer border-b border-border p-4 text-start transition-all last:border-b-0 @2xl:border-b @2xl:even:border-s @3xl:border-b-0 @3xl:border-e @3xl:last:border-e-0",
                  selectedMetric === metric.key ? "bg-muted/50" : "hover:bg-muted/25",
                )}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground">{metric.label}</span>
                  <Badge variant={badgeVariant} appearance="outline">
                    {metric.direction === "up" ? (
                      <ArrowUp className="size-3" />
                    ) : metric.direction === "down" ? (
                      <ArrowDown className="size-3" />
                    ) : (
                      <Minus className="size-3" />
                    )}
                    {metric.direction === "flat" ? "0.0%" : `${metric.pct.toFixed(1)}%`}
                  </Badge>
                </div>
                <div className="text-2xl font-bold tabular-nums">
                  {metric.format(metric.value)}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {metric.baselineLabel}
                </div>
              </button>
            );
          })}
        </div>
      </CardHeader>

      <CardContent className="px-2.5 py-6">
        <ChartContainer
          config={chartConfig}
          className="h-80 w-full overflow-visible [&_.recharts-curve.recharts-tooltip-cursor]:stroke-initial"
        >
          <LineChart
            data={series}
            margin={{
              top: 20,
              right: 20,
              left: 5,
              bottom: 16,
            }}
            style={{ overflow: "visible" }}
          >
            <defs>
              <pattern id="adminDotGrid" x="0" y="0" width="20" height="20" patternUnits="userSpaceOnUse">
                <circle cx="10" cy="10" r="1" fill="var(--input)" fillOpacity="1" />
              </pattern>
              <filter id="adminLineShadow" x="-100%" y="-100%" width="300%" height="300%">
                <feDropShadow
                  dx="4"
                  dy="6"
                  stdDeviation="18"
                  floodColor={`${activeColor}60`}
                />
              </filter>
              <filter id="adminDotShadow" x="-50%" y="-50%" width="200%" height="200%">
                <feDropShadow dx="2" dy="2" stdDeviation="3" floodColor="rgba(0,0,0,0.5)" />
              </filter>
            </defs>

            <XAxis
              dataKey="label"
              axisLine={false}
              tickLine={false}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              tickMargin={10}
            />

            <YAxis
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              tickMargin={10}
              tickCount={6}
              tickFormatter={(value: number) => activeMetric.format(value)}
            />

            <ChartTooltip
              content={<CustomTooltip metrics={metrics} />}
              cursor={{ stroke: "var(--border)" }}
            />

            <rect
              x="60px"
              y="-20px"
              width="calc(100% - 75px)"
              height="calc(100% - 10px)"
              fill="url(#adminDotGrid)"
              style={{ pointerEvents: "none" }}
            />

            <Line
              type="monotone"
              dataKey={selectedMetric}
              stroke={activeColor}
              strokeWidth={2}
              filter="url(#adminLineShadow)"
              dot={false}
              activeDot={{
                r: 6,
                fill: activeColor,
                stroke: "white",
                strokeWidth: 2,
                filter: "url(#adminDotShadow)",
              }}
            />
          </LineChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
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

export function AdminBarChart({
  posts,
  range,
}: {
  posts: AnalyticsPostItem[];
  range: AnalyticsRange;
}) {
  const data = useMemo(() => buildBarSeries(posts, range), [posts, range]);

  const verdictCounts = useMemo(() => {
    const cutoff = Date.now() - RANGE_DAYS[range] * DAY_MS;
    const filtered = posts.filter((p) => (p.publishedAt ?? 0) >= cutoff);
    return {
      hits: filtered.filter((p) => p.verdict === "hit").length,
      mids: filtered.filter((p) => p.verdict === "mid").length,
      flops: filtered.filter((p) => p.verdict === "flop").length,
    };
  }, [posts, range]);

  return (
    <BarChartInteractive
      title="Platform Shorts Activity"
      description={RANGE_DESCRIPTIONS[range]}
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
      height={280}
      emptyMessage="No Shorts published in this period yet."
      footer={
        <div className="verdict-row">
          <div className="verdict">
            <span>Hits</span>
            <strong>{verdictCounts.hits}</strong>
          </div>
          <div className="verdict">
            <span>Mid</span>
            <strong>{verdictCounts.mids}</strong>
          </div>
          <div className="verdict">
            <span>Flops</span>
            <strong>{verdictCounts.flops}</strong>
          </div>
        </div>
      }
    />
  );
}
