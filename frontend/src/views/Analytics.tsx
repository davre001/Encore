"use client";

import { useEffect, useMemo, useState } from "react";
import type { AnalyticsRange } from "@/components/charts/WeeklyPostsChart";
import AnalyticsBarChart from "@/components/charts/AnalyticsBarChart";
import AnalyticsLineChart from "@/components/charts/AnalyticsLineChart";
import ViewsVsMedianChart from "@/components/charts/ViewsVsMedianChart";
import Reveal from "@/components/motion/Reveal";
import { useAuth } from "@/context/AuthContext";
import { loadAnalytics, readCachedAnalytics } from "@/lib/analyticsCache";
import { getCalendarPeriod, isInPeriod } from "@/lib/analyticsPeriods";
import type { AnalyticsData } from "@/types";

const RANGES: { id: AnalyticsRange; label: string }[] = [
  { id: "week", label: "Weekly" },
  { id: "month", label: "Monthly" },
  { id: "6m", label: "6 months" },
  { id: "year", label: "Yearly" },
];

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

const EMPTY_ANALYTICS: AnalyticsData = {
  posts: [],
  summary: {
    posts: 0,
    totalViews: 0,
    median: 0,
    hitRate: 0,
    hits: 0,
    flops: 0,
    mids: 0,
  },
  playbook: [],
};

export default function Analytics() {
  const { user } = useAuth();
  const [range, setRange] = useState<AnalyticsRange>("week");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [data, setData] = useState<AnalyticsData>(
    () => readCachedAnalytics(user?.id) ?? EMPTY_ANALYTICS,
  );

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    const cancelAnalytics = loadAnalytics(user?.id, setData, {
      pollIntervalMs: 60_000,
    });
    return cancelAnalytics;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const activeRange = RANGES.find((r) => r.id === range) ?? RANGES[0];
  const period = useMemo(() => getCalendarPeriod(range, nowMs), [range, nowMs]);

  const filteredPosts = useMemo(() => {
    return data.posts.filter((post) =>
      isInPeriod(post.publishedAt, period.startMs, period.endMs),
    );
  }, [data.posts, period.startMs, period.endMs]);

  const summary = useMemo(() => {
    const totalViews = filteredPosts.reduce((sum, post) => sum + post.views, 0);
    const median = computeMedian(filteredPosts.map((post) => post.views));
    const concluded = filteredPosts.filter((post) => post.verdict !== "pending");
    const hits = concluded.filter((post) => post.verdict === "hit").length;
    const mids = concluded.filter((post) => post.verdict === "mid").length;
    const flops = concluded.filter((post) => post.verdict === "flop").length;
    const hitRate = concluded.length > 0 ? hits / concluded.length : 0;
    return {
      posts: filteredPosts.length,
      totalViews,
      median,
      hitRate,
      hits,
      mids,
      flops,
    };
  }, [filteredPosts]);

  return (
    <main className="analytics">
      <Reveal as="header" className="analytics__intro">
        <div>
          <h1>YouTube analytics</h1>
          <p>
            Live YouTube Shorts performance for {period.label} ({period.resetHint.toLowerCase()}).
          </p>
        </div>
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            marginTop: "1.15rem",
          }}
        >
          <div className="hist__filters" role="tablist" aria-label="Filter analytics range">
            {RANGES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={range === item.id}
                className={range === item.id ? "chip is-on" : "chip"}
                onClick={() => setRange(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </Reveal>

      <AnalyticsLineChart posts={data.posts} range={range} />

      <AnalyticsBarChart posts={data.posts} range={range} />

      <ViewsVsMedianChart
        posts={filteredPosts}
        median={summary.median}
        rangeLabel={activeRange.label}
        hits={summary.hits}
        mids={summary.mids}
        flops={summary.flops}
      />
    </main>
  );
}
