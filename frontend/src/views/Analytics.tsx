"use client";

import { useEffect, useMemo, useState } from "react";
import ViewsBars from "@/components/charts/ViewsBars";
import WeeklyPostsChart, { type AnalyticsRange } from "@/components/charts/WeeklyPostsChart";
import CountUp from "@/components/motion/CountUp";
import Reveal from "@/components/motion/Reveal";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import { hoverLift } from "@/lib/motion";
import { useAuth } from "@/context/AuthContext";
import { loadAnalytics } from "@/lib/analyticsCache";
import type { AnalyticsData } from "@/types";

const DAY_MS = 24 * 60 * 60 * 1000;

const RANGES: { id: AnalyticsRange; label: string; days: number; title: string }[] = [
  { id: "week", label: "Weeks", days: 7, title: "Posted this week" },
  { id: "month", label: "Months", days: 30, title: "Posted this month" },
  { id: "6m", label: "Past 6 months", days: 183, title: "Posted in past 6 months" },
  { id: "year", label: "Past year", days: 365, title: "Posted in past year" },
];

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export default function Analytics() {
  const { user } = useAuth();
  const [range, setRange] = useState<AnalyticsRange>("week");
  const [data, setData] = useState<AnalyticsData>({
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
  });

  useEffect(() => {
    const cancelAnalytics = loadAnalytics(user?.id, setData);
    return cancelAnalytics;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const activeRange = RANGES.find((r) => r.id === range) ?? RANGES[0];

  const filteredPosts = useMemo(() => {
    const cutoff = Date.now() - activeRange.days * DAY_MS;
    return data.posts.filter((post) => (post.publishedAt ?? 0) >= cutoff);
  }, [data.posts, activeRange.days]);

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
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: "1rem",
            flexWrap: "wrap",
          }}
        >
          <div>
            <h1>YouTube analytics</h1>
            <p>
              Live YouTube Shorts performance across your uploaded videos, compared
              against your median.
            </p>
          </div>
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

      <Stagger as="section" className="kpi-row" stagger={0.08}>
        <StaggerItem as="article" className="kpi" whileHover={hoverLift}>
          <div className="kpi__label">Posts</div>
          <div className="kpi__value">
            <CountUp value={summary.posts} />
          </div>
          <div className="kpi__hint">{activeRange.label}</div>
        </StaggerItem>
        <StaggerItem as="article" className="kpi" whileHover={hoverLift}>
          <div className="kpi__label">Total views</div>
          <div className="kpi__value">
            <CountUp value={summary.totalViews} />
          </div>
          <div className="kpi__hint">Live YouTube views</div>
        </StaggerItem>
        <StaggerItem as="article" className="kpi" whileHover={hoverLift}>
          <div className="kpi__label">Your median</div>
          <div className="kpi__value">
            <CountUp value={summary.median} />
          </div>
          <div className="kpi__hint">Median views per Short</div>
        </StaggerItem>
        <StaggerItem as="article" className="kpi" whileHover={hoverLift}>
          <div className="kpi__label">Hit rate</div>
          <div className="kpi__value">
            <CountUp value={Math.round(summary.hitRate * 100)} suffix="%" />
          </div>
          <div className="kpi__hint">
            {summary.hits} hits · {summary.mids} mid · {summary.flops} flops
          </div>
        </StaggerItem>
      </Stagger>

      <div className="analytics__grid">
        <section className="panel">
          <div className="panel__head">
            <h2 className="panel__title">Views vs your median</h2>
            <span className="panel__meta">
              Median {summary.median.toLocaleString()} views
            </span>
          </div>
          <div className="well">
            <ViewsBars
              posts={filteredPosts}
              median={summary.median}
              maxBars={12}
              emptyTitle={`No Shorts posted in ${activeRange.label.toLowerCase()}`}
              emptyHint="Switch to a wider range above or publish a Short from the editor."
            />
          </div>
          <div className="verdict-row">
            <div className="verdict">
              <span>Hits</span>
              <strong>{summary.hits}</strong>
            </div>
            <div className="verdict">
              <span>Mid</span>
              <strong>{summary.mids}</strong>
            </div>
            <div className="verdict">
              <span>Flops</span>
              <strong>{summary.flops}</strong>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel__head">
            <h2 className="panel__title">{activeRange.title}</h2>
            <span className="panel__meta">
              {filteredPosts.length} {filteredPosts.length === 1 ? "upload" : "uploads"}
            </span>
          </div>
          <div className="well">
            <WeeklyPostsChart posts={filteredPosts} range={range} />
          </div>
        </section>
      </div>
    </main>
  );
}
