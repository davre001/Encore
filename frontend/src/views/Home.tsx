"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clock,
  Compass,
  Film,
  Minus,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { loadAnalytics, readCachedAnalytics } from "@/lib/analyticsCache";
import {
  computeCountDelta,
  computeHitRateDelta,
  computeMedianDelta,
  formatDeltaPct,
  type DeltaResult,
} from "@/lib/analyticsDeltas";
import { getCalendarPeriod, isInPeriod } from "@/lib/analyticsPeriods";
import InteractiveWalkthrough, { walkthroughStorageKey } from "@/components/InteractiveWalkthrough";
import SeasonalSnowfall from "@/components/SeasonalSnowfall";
import AnalyticsBarChart from "@/components/charts/AnalyticsBarChart";
import VerdictDonut from "@/components/charts/VerdictDonut";
import Reveal from "@/components/motion/Reveal";
import CountUp from "@/components/motion/CountUp";
import { Stagger, StaggerItem } from "@/components/motion/Stagger";
import * as api from "@/api/client";
import type { AnalyticsData } from "@/types";
import { formatWhen, loadProjects, saveProjects, type Project } from "@/lib/mockProjects";

function isHolidaySeason(date: Date): boolean {
  return date.getMonth() === 11 && date.getDate() >= 20;
}

function isNewYear(date: Date): boolean {
  return date.getMonth() === 0 && date.getDate() <= 3;
}

function greeting(date: Date): string {
  if (isHolidaySeason(date)) return "Season's greetings";
  if (isNewYear(date)) return "Happy New Year";
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  return "Good evening";
}

function greetingEmoji(date: Date): string {
  if (isHolidaySeason(date)) return "❄️";
  if (isNewYear(date)) return "🎉";
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "☀️";
  if (hour >= 12 && hour < 17) return "🌤️";
  return "🌙";
}

const VERDICT_ICON = {
  hit: Check,
  mid: Minus,
  flop: CircleAlert,
  pending: Clock,
} as const;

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

export default function Home() {
  const { user } = useAuth();
  const [now, setNow] = useState(() => new Date());
  const [projects, setProjects] = useState<Project[]>(() => loadProjects());
  const [analytics, setAnalytics] = useState<AnalyticsData>(
    () => readCachedAnalytics(user?.id) ?? EMPTY_ANALYTICS,
  );
  const [tourOpen, setTourOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("tour") === "1") {
      setTourOpen(true);
      window.history.replaceState({}, "", "/home");
    }
    const onOpenTour = () => setTourOpen(true);
    window.addEventListener("encore:open-tour", onOpenTour);
    return () => window.removeEventListener("encore:open-tour", onOpenTour);
  }, []);

  const handleCloseTour = useCallback(() => {
    try {
      window.localStorage.setItem(walkthroughStorageKey(user?.id), "1");
    } catch {
      /* ignore storage errors */
    }
    setTourOpen(false);
  }, [user?.id]);

  useEffect(() => {
    const cached = loadProjects();
    if (cached.length > 0) setProjects(cached);
    const tick = window.setInterval(() => setNow(new Date()), 60_000);

    const refreshProjects = () => {
      api
        .listProjects()
        .then((backendProjects) => {
          if (!Array.isArray(backendProjects)) return;
          const mapped: Project[] = backendProjects.map((bp) => ({
            id: bp.id,
            name: bp.name,
            updatedAt: bp.updatedAt,
            clips:
              (bp.clips?.length || 0) +
              (bp.takeSegments?.length > 1 ? bp.takeSegments.length : 0),
            status: bp.postUrl ? bp.status : "draft",
            verdict: bp.postUrl ? (bp.verdict ?? undefined) : undefined,
            views: bp.postUrl ? (bp.views ?? undefined) : undefined,
            url: bp.postUrl ?? undefined,
          }));
          setProjects(mapped);
          try {
            saveProjects(mapped);
          } catch {
            /* ignore storage quota errors */
          }
        })
        .catch(() => {});
    };

    let lastProjectsFetchAt = Date.now();
    refreshProjects();
    const maybeRefreshProjects = (force = false) => {
      const nowMs = Date.now();
      if (!force && nowMs - lastProjectsFetchAt < 15_000) return;
      lastProjectsFetchAt = nowMs;
      refreshProjects();
    };
    const projectsInterval = window.setInterval(() => {
      if (document.visibilityState === "visible") maybeRefreshProjects(true);
    }, 45_000);
    const onFocus = () => maybeRefreshProjects(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeRefreshProjects(false);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    // Last good numbers show instantly, then a retrying fetch refreshes them.
    const cancelAnalytics = loadAnalytics(user?.id, setAnalytics, {
      pollIntervalMs: 60_000,
    });

    return () => {
      cancelAnalytics();
      window.clearInterval(tick);
      window.clearInterval(projectsInterval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const recentActivity = useMemo(
    () =>
      [...projects]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5),
    [projects],
  );

  const summary = analytics.summary;
  const posts = analytics.posts;
  const firstName = (user?.name ?? "there").split(" ")[0];
  const hello = useMemo(() => greeting(now), [now]);
  const wave = useMemo(() => greetingEmoji(now), [now]);

  const nowMs = now.getTime();

  const best = posts.length > 0
    ? posts.reduce((top, post) => (post.views > top.views ? post : top), posts[0])
    : null;

  const weeklyStats = useMemo(() => {
    const week = getCalendarPeriod("week", nowMs);
    const weeklyPosts = posts.filter((p) =>
      isInPeriod(p.publishedAt, week.startMs, week.endMs),
    );
    const hits = weeklyPosts.filter((p) => p.verdict === "hit").length;
    const views = weeklyPosts.reduce((sum, p) => sum + p.views, 0);
    let median = summary.median;
    if (weeklyPosts.length > 0) {
      const sorted = weeklyPosts.map((p) => p.views).sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      median =
        sorted.length % 2 === 1
          ? Math.round(sorted[mid])
          : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    }
    return { count: weeklyPosts.length, hits, views, median };
  }, [posts, nowMs, summary.median]);

  const viewsDelta = useMemo(
    () =>
      computeCountDelta(
        posts.map((p) => ({ ts: p.publishedAt ?? 0, value: p.views })),
        "week",
        nowMs,
      ),
    [posts, nowMs],
  );
  const hitRateDelta = useMemo(
    () => computeHitRateDelta(posts, "week", nowMs),
    [posts, nowMs],
  );
  const medianDelta = useMemo(
    () => computeMedianDelta(posts, "week", nowMs),
    [posts, nowMs],
  );
  const tapesDelta = useMemo(
    () =>
      computeCountDelta(
        projects.map((p) => ({ ts: p.updatedAt ?? 0, value: 1 })),
        "week",
        nowMs,
      ),
    [projects, nowMs],
  );

  const renderTrendPill = (delta: DeltaResult) => {
    const Icon =
      delta.direction === "up"
        ? TrendingUp
        : delta.direction === "down"
          ? TrendingDown
          : Minus;
    return (
      <span className={`trend trend--${delta.direction}`}>
        <Icon aria-hidden="true" /> {formatDeltaPct(delta)}
      </span>
    );
  };

  const cards = [
    {
      label: "Total views",
      value: summary.totalViews,
      suffix: "",
      delta: {
        dir: viewsDelta.direction,
        text: `${formatDeltaPct(viewsDelta)} · ${summary.posts} posts tracked`,
      },
    },
    {
      label: "Hit rate",
      value: Math.round(summary.hitRate * 100),
      suffix: "%",
      delta: {
        dir: hitRateDelta.direction,
        text: `${formatDeltaPct(hitRateDelta)} · ${summary.hits} hits · ${summary.flops} flops`,
      },
    },
    {
      label: "Median views",
      value: summary.median,
      suffix: "",
      delta: best && summary.median > 0
        ? {
            dir: medianDelta.direction,
            text: `${formatDeltaPct(medianDelta)} · Best ran ${(best.views / summary.median).toFixed(1)}× median`,
          }
        : {
            dir: medianDelta.direction,
            text: `${formatDeltaPct(medianDelta)} · Based on real posts`,
          },
    },
    {
      label: "Tapes",
      value: projects.length,
      suffix: "",
      delta: {
        dir: tapesDelta.direction,
        text: `${formatDeltaPct(tapesDelta)} · In history`,
      },
    },
  ];

  return (
    <main className="dash">
      <SeasonalSnowfall active={isHolidaySeason(now)} />
      <Reveal as="header" className="dash__head">
        <div>
          <h1 className="dash__greeting">
            {hello}, {firstName} {wave}
          </h1>
          <p>
            {summary.posts === 0
              ? "No published posts yet. Drop a long take in the editor to start creating cuts."
              : weeklyStats.count > 0
                ? `${weeklyStats.hits} ${weeklyStats.hits === 1 ? "hit" : "hits"} this week · ${weeklyStats.views.toLocaleString()} views (${formatDeltaPct(viewsDelta)}) · median ${weeklyStats.median.toLocaleString()} views. Open a tape or pick up a leftover.`
                : `0 hits this week · median ${summary.median.toLocaleString()} views overall. Open a tape or pick up a leftover.`}
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => setTourOpen(true)}
          >
            <Compass size={16} aria-hidden="true" />
            Tour
          </button>
          <Link href="/editor" className="btn btn--primary" data-tour="home-editor-cta">
            Open editor
          </Link>
        </div>
      </Reveal>

      <div data-tour="home-kpis">
        <Stagger className="kpis" stagger={0.04} inView={false}>
          {cards.map((card) => (
            <StaggerItem as="article" key={card.label} className="kpis__cell">
              <span className="kpis__label">{card.label}</span>
              <div className="kpis__value">
                <CountUp value={card.value} suffix={card.suffix} />
              </div>
              <div
                className={`kpis__delta${
                  card.delta.dir ? ` is-${card.delta.dir}` : ""
                }`}
              >
                {card.delta.dir === "up" ? <ChevronUp aria-hidden="true" /> : null}
                {card.delta.dir === "down" ? (
                  <ChevronDown aria-hidden="true" />
                ) : null}
                {card.delta.dir === "flat" ? <Minus aria-hidden="true" /> : null}
                <span>{card.delta.text}</span>
              </div>
            </StaggerItem>
          ))}
        </Stagger>
      </div>

      <div className="dash__row dash__row--wide">
        <div data-tour="home-views-chart" className="h-full">
          <AnalyticsBarChart
            posts={posts}
            range="week"
            title="Views this week"
            description="YouTube views from the last 7 days, against your median."
            height={270}
            className="h-full"
            headerAction={renderTrendPill(viewsDelta)}
          />
        </div>

        <section className="panel dash__verdict-panel" data-tour="home-verdict">
          <div className="panel__head">
            <div className="panel__heading">
              <div className="panel__titlerow">
                <h2 className="panel__title">Verdict split</h2>
                {renderTrendPill(hitRateDelta)}
              </div>
              <p className="panel__sub">
                Hits, mids, and flops across the week.
              </p>
            </div>
            <Link href="/analytics" className="panel__meta">
              View all
            </Link>
          </div>
          <div className="well dash__verdict-well">
            <VerdictDonut
              hits={summary.hits}
              mids={summary.mids}
              flops={summary.flops}
            />
          </div>
        </section>
      </div>

      <section className="panel" data-tour="home-recent">
        <div className="panel__head">
          <h2 className="panel__title">Recent activity</h2>
          <Link href="/history" className="panel__meta">
            View all
          </Link>
        </div>
        <div className="well well--list">
          {recentActivity.length === 0 ? (
            <p className="panel__empty">
              No recent edit activity yet. Open the editor and drop a take to get started.
            </p>
          ) : (
            recentActivity.map((project) => {
              const isPosted = Boolean(project.url);
              const Icon =
                isPosted && project.verdict ? (VERDICT_ICON[project.verdict] ?? Minus) : Film;
              const iconTone = isPosted ? (project.verdict ?? "posted") : "draft";
              const clipLabel = project.clips === 1 ? "clip" : "clips";
              const meta = isPosted
                ? `${project.verdict ? project.verdict.toUpperCase() : "Posted"} · ${(project.views ?? 0).toLocaleString()} views · ${formatWhen(project.updatedAt)}`
                : `Edited · ${project.clips} ${clipLabel} · ${formatWhen(project.updatedAt)}`;

              return (
                <Link
                  key={project.id}
                  href={`/editor?project=${project.id}`}
                  className="row"
                  style={{ textDecoration: "none", color: "inherit" }}
                >
                  <span className={`row__icon is-${iconTone}`} aria-hidden="true">
                    <Icon />
                  </span>
                  <div className="row__body">
                    <p className="row__name">{project.name}</p>
                    <p className="row__meta">{meta}</p>
                  </div>
                </Link>
              );
            })
          )}
        </div>
      </section>

      <InteractiveWalkthrough
        open={tourOpen}
        onClose={handleCloseTour}
        userId={user?.id}
      />
    </main>
  );
}
