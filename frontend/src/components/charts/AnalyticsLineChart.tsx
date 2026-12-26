'use client';

import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Minus } from 'lucide-react';
import { Line, LineChart, XAxis, YAxis } from 'recharts';
import { Badge } from '@/components/ui/badge-2';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
} from '@/components/ui/line-charts-6';
import type { AnalyticsRange } from '@/components/charts/WeeklyPostsChart';
import type { AnalyticsPostItem } from '@/types';
import { cn } from '@/lib/utils';

type MetricKey = 'views' | 'uploads' | 'likes' | 'hitRate';

type Point = {
  label: string;
  tooltipLabel: string;
  views: number;
  uploads: number;
  likes: number;
  hits: number;
  concluded: number;
  hitRate: number;
};

type DeltaDirection = 'up' | 'down' | 'flat';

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

const RANGE_DAYS: Record<AnalyticsRange, number> = {
  week: 7,
  month: 30,
  '6m': 183,
  year: 365,
};

const chartConfig = {
  views: {
    label: 'Views',
    color: '#14b8a6',
  },
  uploads: {
    label: 'Uploads',
    color: '#8b5cf6',
  },
  likes: {
    label: 'Likes',
    color: '#84cc16',
  },
  hitRate: {
    label: 'Hit Rate',
    color: '#0ea5e9',
  },
} satisfies ChartConfig;

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function emptyPoint(label: string, tooltipLabel: string): Point {
  return {
    label,
    tooltipLabel,
    views: 0,
    uploads: 0,
    likes: 0,
    hits: 0,
    concluded: 0,
    hitRate: 0,
  };
}

function addPost(point: Point, post: AnalyticsPostItem) {
  point.views += post.views;
  point.uploads += 1;
  point.likes += post.likes ?? 0;
  if (post.verdict !== 'pending') {
    point.concluded += 1;
    if (post.verdict === 'hit') point.hits += 1;
  }
}

function finalizePoints(points: Point[]): Point[] {
  return points.map((p) => ({
    ...p,
    hitRate: p.concluded > 0 ? Math.round((p.hits / p.concluded) * 100) : 0,
  }));
}

function buildSeries(posts: AnalyticsPostItem[], range: AnalyticsRange): Point[] {
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  if (range === 'week') {
    const points = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(now);
      d.setDate(now.getDate() - (6 - i));
      const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      return { key: dayKey(d), point: emptyPoint(label, label) };
    });
    const map = new Map(points.map((x) => [x.key, x.point]));
    for (const post of posts) {
      if (!post.publishedAt) continue;
      const target = map.get(dayKey(new Date(post.publishedAt)));
      if (target) addPost(target, post);
    }
    return finalizePoints(points.map((x) => x.point));
  }

  if (range === 'month') {
    const bucketCount = 10;
    const spanDays = 3;
    const endMs = now.getTime() + DAY_MS;
    const startMs = endMs - bucketCount * spanDays * DAY_MS;
    const points = Array.from({ length: bucketCount }, (_, i) => {
      const bStart = new Date(startMs + i * spanDays * DAY_MS);
      const bEnd = new Date(startMs + (i + 1) * spanDays * DAY_MS - 1);
      const startLabel = bStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const endLabel = bEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      return emptyPoint(startLabel, `${startLabel} – ${endLabel}`);
    });
    for (const post of posts) {
      if (!post.publishedAt || post.publishedAt < startMs || post.publishedAt >= endMs) continue;
      const idx = Math.min(
        bucketCount - 1,
        Math.floor((post.publishedAt - startMs) / (spanDays * DAY_MS)),
      );
      addPost(points[idx], post);
    }
    return finalizePoints(points);
  }

  const monthsCount = range === '6m' ? 6 : 12;
  const points = Array.from({ length: monthsCount }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (monthsCount - 1 - i), 1);
    const label = d.toLocaleDateString('en-US', { month: 'short' });
    const tooltipLabel = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return { key: monthKey(d), point: emptyPoint(label, tooltipLabel) };
  });
  const map = new Map(points.map((x) => [x.key, x.point]));
  for (const post of posts) {
    if (!post.publishedAt) continue;
    const target = map.get(monthKey(new Date(post.publishedAt)));
    if (target) addPost(target, post);
  }
  return finalizePoints(points.map((x) => x.point));
}

function summarize(list: AnalyticsPostItem[]) {
  const views = list.reduce((sum, p) => sum + p.views, 0);
  const uploads = list.length;
  const likes = list.reduce((sum, p) => sum + (p.likes ?? 0), 0);
  const concludedList = list.filter((p) => p.verdict !== 'pending');
  const concluded = concludedList.length;
  const hits = concludedList.filter((p) => p.verdict === 'hit').length;
  const hitRate = concluded > 0 ? Math.round((hits / concluded) * 100) : 0;
  return { views, uploads, likes, hitRate, concluded };
}

function computeDelta(
  key: MetricKey,
  compareCurrent: number,
  baseline: number,
): { pct: number; direction: DeltaDirection } {
  if (key === 'hitRate') {
    const diff = compareCurrent - baseline;
    const direction: DeltaDirection = diff > 0.05 ? 'up' : diff < -0.05 ? 'down' : 'flat';
    return { pct: Math.abs(diff), direction };
  }
  if (baseline > 0) {
    const change = ((compareCurrent - baseline) / baseline) * 100;
    const direction: DeltaDirection = change > 0.05 ? 'up' : change < -0.05 ? 'down' : 'flat';
    return { pct: Math.abs(change), direction };
  }
  return {
    pct: compareCurrent > 0 ? 100 : 0,
    direction: compareCurrent > 0 ? 'up' : 'flat',
  };
}

function formatBaselineAvg(val: number, format: (v: number) => string): string {
  return val >= 1 ? format(Math.round(val)) : val.toFixed(1);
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

export default function AnalyticsLineChart({
  posts,
  range,
}: {
  posts: AnalyticsPostItem[];
  range: AnalyticsRange;
}) {
  const [selectedMetric, setSelectedMetric] = useState<MetricKey>('views');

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
    const olderPosts = posts.filter((p) => {
      const ts = p.publishedAt ?? 0;
      return ts > 0 && ts < curStart;
    });

    const cur = summarize(currentPosts);
    const prev = summarize(previousPosts);
    const olderSummary = summarize(olderPosts);
    const earliestOlder =
      olderPosts.length > 0
        ? olderPosts.reduce(
            (minTs, p) => Math.min(minTs, p.publishedAt ?? minTs),
            olderPosts[0].publishedAt ?? curStart,
          )
        : curStart;
    const elapsedPeriods = Math.max(1, (curStart - earliestOlder) / windowMs);

    const sortedCurrent = [...currentPosts].sort(
      (a, b) => (a.publishedAt ?? 0) - (b.publishedAt ?? 0),
    );
    const splitIdx = Math.floor(sortedCurrent.length / 2);
    const earlierSummary =
      sortedCurrent.length >= 2 ? summarize(sortedCurrent.slice(0, splitIdx)) : null;
    const recentSummary =
      sortedCurrent.length >= 2 ? summarize(sortedCurrent.slice(splitIdx)) : null;

    const buildMetric = (
      key: MetricKey,
      label: string,
      format: (val: number) => string,
    ): MetricDef => {
      const value = cur[key];

      // Tier 1: Immediately prior period
      const hasPrevBaseline = key === 'hitRate' ? prev.concluded > 0 : prev[key] > 0;
      if (previousPosts.length > 0 && hasPrevBaseline) {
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
      }

      // Tier 2: Historical per-period average
      if (olderPosts.length > 0) {
        if (key === 'hitRate' && olderSummary.concluded > 0) {
          const baseline = olderSummary.hitRate;
          const { pct, direction } = computeDelta(key, value, baseline);
          return {
            key,
            label,
            value,
            baselineLabel: `from ${format(baseline)} avg`,
            pct,
            direction,
            format,
          };
        }
        if (key !== 'hitRate') {
          const avg = olderSummary[key] / elapsedPeriods;
          if (avg > 0) {
            const { pct, direction } = computeDelta(key, value, avg);
            return {
              key,
              label,
              value,
              baselineLabel: `from ${formatBaselineAvg(avg, format)} avg`,
              pct,
              direction,
              format,
            };
          }
        }
      }

      // Tier 3: Earlier vs recent half within the selected range
      if (earlierSummary && recentSummary) {
        const earlierVal = earlierSummary[key];
        const recentVal = recentSummary[key];
        const hasHalfBaseline =
          key === 'hitRate' ? earlierSummary.concluded > 0 : earlierVal > 0;
        if (hasHalfBaseline) {
          const { pct, direction } = computeDelta(key, recentVal, earlierVal);
          return {
            key,
            label,
            value,
            baselineLabel: `from ${format(earlierVal)} earlier`,
            pct,
            direction,
            format,
          };
        }
      }

      // Tier 4: Fallback when no baseline exists yet
      const { pct, direction } = computeDelta(key, value, 0);
      return {
        key,
        label,
        value,
        baselineLabel: 'from 0',
        pct,
        direction,
        format,
      };
    };

    const defs: MetricDef[] = [
      buildMetric('views', 'Views', (val) => Math.round(val).toLocaleString()),
      buildMetric('uploads', 'Uploads', (val) => Math.round(val).toLocaleString()),
      buildMetric('likes', 'Likes', (val) => Math.round(val).toLocaleString()),
      buildMetric('hitRate', 'Hit Rate', (val) => `${Math.round(val)}%`),
    ];

    return {
      series: buildSeries(posts, range),
      metrics: defs,
    };
  }, [posts, range]);

  const activeColor = chartConfig[selectedMetric].color;
  const activeMetric = metrics.find((m) => m.key === selectedMetric) ?? metrics[0];

  return (
    <Card className="@container w-full overflow-hidden">
      <CardHeader className="p-0">
        <div className="grid w-full grow @2xl:grid-cols-2 @3xl:grid-cols-4">
          {metrics.map((metric) => {
            const badgeVariant =
              metric.direction === 'up'
                ? 'success'
                : metric.direction === 'down'
                  ? 'destructive'
                  : 'secondary';

            return (
              <button
                key={metric.key}
                type="button"
                onClick={() => setSelectedMetric(metric.key)}
                className={cn(
                  'flex-1 cursor-pointer border-b border-border p-4 text-start transition-all last:border-b-0 @2xl:border-b @2xl:even:border-s @3xl:border-b-0 @3xl:border-e @3xl:last:border-e-0',
                  selectedMetric === metric.key ? 'bg-muted/50' : 'hover:bg-muted/25',
                )}
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground">{metric.label}</span>
                  <Badge variant={badgeVariant} appearance="outline">
                    {metric.direction === 'up' ? (
                      <ArrowUp className="size-3" />
                    ) : metric.direction === 'down' ? (
                      <ArrowDown className="size-3" />
                    ) : (
                      <Minus className="size-3" />
                    )}
                    {metric.direction === 'flat' ? '0.0%' : `${metric.pct.toFixed(1)}%`}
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
            style={{ overflow: 'visible' }}
          >
            <defs>
              <pattern id="encoreDotGrid" x="0" y="0" width="20" height="20" patternUnits="userSpaceOnUse">
                <circle cx="10" cy="10" r="1" fill="var(--input)" fillOpacity="1" />
              </pattern>
              <filter id="encoreLineShadow" x="-100%" y="-100%" width="300%" height="300%">
                <feDropShadow
                  dx="4"
                  dy="6"
                  stdDeviation="18"
                  floodColor={`${activeColor}60`}
                />
              </filter>
              <filter id="encoreDotShadow" x="-50%" y="-50%" width="200%" height="200%">
                <feDropShadow dx="2" dy="2" stdDeviation="3" floodColor="rgba(0,0,0,0.5)" />
              </filter>
            </defs>

            <XAxis
              dataKey="label"
              axisLine={false}
              tickLine={false}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickMargin={10}
            />

            <YAxis
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickMargin={10}
              tickCount={6}
              tickFormatter={(value: number) => activeMetric.format(value)}
            />

            <ChartTooltip
              content={<CustomTooltip metrics={metrics} />}
              cursor={{ stroke: 'var(--border)' }}
            />

            <rect
              x="60px"
              y="-20px"
              width="calc(100% - 75px)"
              height="calc(100% - 10px)"
              fill="url(#encoreDotGrid)"
              style={{ pointerEvents: 'none' }}
            />

            <Line
              type="monotone"
              dataKey={selectedMetric}
              stroke={activeColor}
              strokeWidth={2}
              filter="url(#encoreLineShadow)"
              dot={false}
              activeDot={{
                r: 6,
                fill: activeColor,
                stroke: 'white',
                strokeWidth: 2,
                filter: 'url(#encoreDotShadow)',
              }}
            />
          </LineChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
