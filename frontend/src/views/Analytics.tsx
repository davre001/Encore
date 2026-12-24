"use client";

import { useEffect, useMemo, useState } from "react";
import ViewsBars from "@/components/charts/ViewsBars";
import WeeklyPostsChart from "@/components/charts/WeeklyPostsChart";
import CountUp from "@/components/motion/CountUp";
import Reveal from "@/components/motion/Reveal";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import { hoverLift } from "@/lib/motion";
import { useAuth } from "@/context/AuthContext";
import { loadAnalytics } from "@/lib/analyticsCache";
import type { AnalyticsData } from "@/types";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export default function Analytics() {
  const { user } = useAuth();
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

  const summary = data.summary;
  const posts = data.posts;

  const weeklyCount = useMemo(() => {
    const cutoff = Date.now() - WEEK_MS;
    return posts.filter((p) => (p.publishedAt ?? 0) >= cutoff).length;
  }, [posts]);

  return (
    <main className="analytics">
      <Reveal as="header" className="analytics__intro">
        <h1>YouTube analytics</h1>
        <p>
          Live YouTube Shorts performance across your uploaded videos, compared
          against your median.
        </p>
      </Reveal>

      <Stagger as="section" className="kpi-row" stagger={0.08}>
        <StaggerItem as="article" className="kpi" whileHover={hoverLift}>
          <div className="kpi__label">Posts</div>
          <div className="kpi__value">
            <CountUp value={summary.posts} />
          </div>
          <div className="kpi__hint">
            {weeklyCount > 0 ? `${weeklyCount} in the last 7 days` : "Published on YouTube"}
          </div>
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
            <ViewsBars posts={posts} median={summary.median} maxBars={10} />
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
            <h2 className="panel__title">Posted this week</h2>
            <span className="panel__meta">
              {weeklyCount} {weeklyCount === 1 ? "upload" : "uploads"} · last 7 days
            </span>
          </div>
          <div className="well">
            <WeeklyPostsChart posts={posts} />
          </div>
        </section>
      </div>
    </main>
  );
}
