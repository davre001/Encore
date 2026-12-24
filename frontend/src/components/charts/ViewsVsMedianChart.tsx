"use client";

import { useMemo } from "react";
import {
  BarChartInteractive,
  type BarChartDatum,
} from "@/components/ui/tanstack-charts-bar-interactive";
import type { AnalyticsPostItem } from "@/types";

const MAX_POSTS = 24;
const DUPLICATE_NUDGE_MS = 60_000;

function truncateLabel(title: string | undefined, maxLen = 36): string {
  const clean = (title ?? "").trim();
  if (!clean) return "Untitled Short";
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trimEnd()}…` : clean;
}

export default function ViewsVsMedianChart({
  posts,
  median,
  rangeLabel,
  hits,
  mids,
  flops,
}: {
  posts: AnalyticsPostItem[];
  median: number;
  rangeLabel: string;
  hits: number;
  mids: number;
  flops: number;
}) {
  const data = useMemo<BarChartDatum[]>(() => {
    const withDates = posts
      .filter((p) => typeof p.publishedAt === "number" && p.publishedAt > 0)
      .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
      .slice(0, MAX_POSTS)
      .sort((a, b) => (a.publishedAt ?? 0) - (b.publishedAt ?? 0));

    const usedTimestamps = new Set<number>();
    return withDates.map((post) => {
      let ts = post.publishedAt ?? 0;
      while (usedTimestamps.has(ts)) {
        ts += DUPLICATE_NUDGE_MS;
      }
      usedTimestamps.add(ts);

      return {
        date: new Date(ts),
        label: truncateLabel(post.title),
        primary: post.views,
        secondary: Math.max(0, post.views - median),
      };
    });
  }, [median, posts]);

  return (
    <BarChartInteractive
      title="Views vs your median"
      description={`Comparing each Short against your ${median.toLocaleString()}-view median`}
      data={data}
      primaryTab={{
        label: "Views",
        legendLabel: "Short Views",
        color: "var(--chart-1)",
      }}
      secondaryTab={{
        label: "Above Median",
        legendLabel: "Views Above Median",
        color: "var(--chart-2)",
      }}
      referenceY={median}
      referenceLabel={median > 0 ? `Median ${median.toLocaleString()}` : undefined}
      emptyMessage={`No Shorts posted in ${rangeLabel.toLowerCase()}. Switch to a wider range above or publish a Short from the editor.`}
      footer={
        <div className="verdict-row">
          <div className="verdict">
            <span>Hits</span>
            <strong>{hits}</strong>
          </div>
          <div className="verdict">
            <span>Mid</span>
            <strong>{mids}</strong>
          </div>
          <div className="verdict">
            <span>Flops</span>
            <strong>{flops}</strong>
          </div>
        </div>
      }
    />
  );
}
