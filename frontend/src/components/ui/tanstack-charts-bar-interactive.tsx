"use client";

import { barY, defineChart } from "@tanstack/charts";
import { motion } from "@tanstack/charts/motion";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/react-charts/core";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import { extent, max } from "d3-array";
import { scaleBand, scaleLinear, scaleTime } from "d3-scale";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { ChartConfig } from "@/components/ui/chart";
import { cn } from "@/lib/utils";

export interface BarChartDatum {
  date: Date;
  key?: string;
  label?: string;
  primary: number;
  secondary: number;
}

export interface BarChartTabConfig {
  label: string;
  legendLabel?: string;
  color?: string;
  displayValue?: string;
}

export interface BarChartInteractiveProps {
  title?: string;
  description?: string;
  data?: BarChartDatum[];
  xMode?: "time" | "band";
  primaryTab?: BarChartTabConfig;
  secondaryTab?: BarChartTabConfig;
  headerAction?: ReactNode;
  footer?: ReactNode;
  height?: number;
  className?: string;
  emptyMessage?: string;
}

const HALF_DAY_MS = 12 * 60 * 60 * 1000;

const motionRenderer = motion({
  initial: "always",
  transition: { type: "spring", stiffness: 140, damping: 22, mass: 0.8 },
});

const formatShortDate = (date: Date) =>
  date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });

const formatTooltipDate = (date: unknown) => {
  if (!(date instanceof Date)) return "";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

function computeYUpperBound(yMax: number): number {
  if (yMax <= 0) return 5;
  if (yMax <= 10) return Math.max(5, Math.ceil(yMax));
  if (yMax <= 50) return Math.ceil(yMax / 10) * 10;
  return Math.ceil(yMax / 50) * 50;
}

function isBarChartDatum(value: unknown): value is BarChartDatum {
  return (
    value !== null &&
    typeof value === "object" &&
    "primary" in value &&
    "secondary" in value
  );
}

type MetricTab = "primary" | "secondary";

export const BarChartInteractive = ({
  title = "Activity Highlights",
  description = "Interactive bar chart summary",
  data = [],
  xMode = "time",
  primaryTab = { label: "Views", color: "var(--chart-1)" },
  secondaryTab = { label: "Uploads", color: "var(--chart-2)" },
  headerAction,
  footer,
  height = 280,
  className,
  emptyMessage = "No activity recorded in this range yet.",
}: BarChartInteractiveProps) => {
  const [activeTab, setActiveTab] = useState<MetricTab>("primary");

  const chartConfig = useMemo<ChartConfig>(
    () => ({
      primary: {
        label: primaryTab.label,
        color: primaryTab.color ?? "var(--chart-1)",
      },
      secondary: {
        label: secondaryTab.label,
        color: secondaryTab.color ?? "var(--chart-2)",
      },
    }),
    [primaryTab.color, primaryTab.label, secondaryTab.color, secondaryTab.label],
  );

  const legendLabels = useMemo<Record<MetricTab, string>>(
    () => ({
      primary: primaryTab.legendLabel ?? primaryTab.label,
      secondary: secondaryTab.legendLabel ?? secondaryTab.label,
    }),
    [
      primaryTab.label,
      primaryTab.legendLabel,
      secondaryTab.label,
      secondaryTab.legendLabel,
    ],
  );

  const displayValues = useMemo<Record<MetricTab, string>>(() => {
    const primary = data.reduce((acc, curr) => acc + curr.primary, 0);
    const secondary = data.reduce((acc, curr) => acc + curr.secondary, 0);
    return {
      primary: primaryTab.displayValue ?? primary.toLocaleString("en-US"),
      secondary: secondaryTab.displayValue ?? secondary.toLocaleString("en-US"),
    };
  }, [data, primaryTab.displayValue, secondaryTab.displayValue]);

  const definition = useMemo(() => {
    if (data.length === 0) return null;

    const rows = data.map((d, i) => ({
      ...d,
      bandKey: d.key ?? `${d.date.toISOString()}-${i}`,
    }));
    const byKey = new Map(rows.map((r) => [r.bandKey, r]));

    const activeColor = chartConfig[activeTab].color ?? "var(--chart-1)";
    const yMax = max(rows, (d) => d[activeTab]) ?? 0;
    const yUpper = computeYUpperBound(yMax);

    const [rawMin, rawMax] = extent(rows, (d) => d.date);
    if (xMode === "time" && (!rawMin || !rawMax)) return null;

    const sortedTimes = Array.from(new Set(rows.map((r) => r.date.getTime()))).sort(
      (a, b) => a - b,
    );
    let minStepMs = HALF_DAY_MS * 2;
    for (let i = 1; i < sortedTimes.length; i += 1) {
      const gap = sortedTimes[i] - sortedTimes[i - 1];
      if (gap > 0 && gap < minStepMs) minStepMs = gap;
    }
    const padMs = Math.round(minStepMs * 0.55);

    const xDomain: [Date, Date] =
      rawMin && rawMax
        ? [
            new Date(rawMin.getTime() - padMs),
            new Date(rawMax.getTime() + padMs),
          ]
        : [new Date(), new Date()];

    const barMark =
      xMode === "band"
        ? barY(rows, {
            id: "activity-bar",
            key: (d) => d.bandKey,
            x: (d) => d.bandKey,
            y: (d) => d[activeTab],
            fill: activeColor,
            radius: 2,
          })
        : barY(rows, {
            id: "activity-bar",
            key: (d) => d.date.toISOString(),
            x: (d) => d.date,
            y: (d) => d[activeTab],
            fill: activeColor,
            radius: 2,
          });

    const xScaleConfig =
      xMode === "band"
        ? {
            scale: scaleBand<string>()
              .domain(rows.map((r) => r.bandKey))
              .padding(0.28),
            axis: {
              ticks: {
                format: (val: string) => {
                  const row = byKey.get(val);
                  return row ? formatShortDate(row.date) : val;
                },
              },
              tickLabels: {
                thin: true,
              },
            },
          }
        : {
            scale: scaleTime().domain(xDomain),
            axis: {
              ticks: {
                format: (value: Date) =>
                  value instanceof Date ? formatShortDate(value) : String(value),
              },
            },
          };

    return defineChart(
      {
        renderer: motionRenderer,
        motion: {
          transition: {
            type: "spring",
            stiffness: 140,
            damping: 22,
            mass: 0.8,
          },
        },
        marks: [barMark],
        scales: {
          x: xScaleConfig,
          y: {
            scale: scaleLinear().domain([0, yUpper]).nice(),
            grid: true,
          },
        },
      },
      {
        focus: "group-x",
        tooltip: {
          use: tooltip,
          motion: { type: "spring", stiffness: 140, damping: 16 },
          className: "font-sans! shadow-none!",
          content: (points) => {
            const barPoint = points.find((p) => isBarChartDatum(p.datum));
            const datum = barPoint?.datum as BarChartDatum | undefined;
            if (!datum) return { rows: [] };

            const dateText = formatTooltipDate(datum.date);
            const tooltipTitle = datum.label
              ? `${datum.label} · ${dateText}`
              : dateText;

            return {
              title: tooltipTitle,
              rows: [
                {
                  label: String(chartConfig[activeTab].label ?? activeTab),
                  value: Number(datum[activeTab]).toLocaleString("en-US"),
                  color: activeColor,
                },
              ],
            };
          },
        },
      },
    );
  }, [activeTab, chartConfig, data, xMode]);

  const activeColor = chartConfig[activeTab].color ?? "var(--chart-1)";

  return (
    <Card className={cn("gap-0 py-0", className)}>
      <CardHeader className="flex flex-col items-stretch overflow-hidden rounded-t-[calc(0.75rem-1px)] border-b p-0! gap-0 min-h-0 flex-nowrap sm:flex-row">
        <div className="flex flex-1 flex-col justify-center gap-1 px-6 pt-4 pb-3 sm:pt-6 sm:pb-6">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-lg">{title}</CardTitle>
            {headerAction}
          </div>
          <CardDescription>{description}</CardDescription>
        </div>

        <div className="flex shrink-0">
          {(["primary", "secondary"] as const).map((key) => (
            <button
              key={key}
              type="button"
              data-active={activeTab === key}
              className="backdrop-blur-[26px] backdrop-saturate-[165%] bg-[linear-gradient(180deg,rgba(255,255,255,0.06)_0%,rgba(16,16,22,0.22)_100%)] hover:bg-[linear-gradient(180deg,rgba(255,255,255,0.12)_0%,rgba(16,16,22,0.28)_100%)] data-[active=true]:bg-[linear-gradient(180deg,rgba(255,255,255,0.15)_0%,rgba(16,16,22,0.34)_100%)] data-[active=true]:shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] flex flex-1 cursor-pointer flex-col justify-center gap-1 border-t border-border px-6 py-4 text-left transition-all focus:outline-none even:border-l sm:border-t-0 sm:border-l sm:px-7 sm:py-6"
              onClick={() => setActiveTab(key)}
            >
              <span className="text-muted-foreground text-xs tracking-wider uppercase whitespace-nowrap">
                {chartConfig[key].label}
              </span>
              <span className="text-lg leading-none font-bold tabular-nums whitespace-nowrap sm:text-2xl">
                {displayValues[key]}
              </span>
            </button>
          ))}
        </div>
      </CardHeader>

      <CardContent className="px-2 pt-4 sm:p-6 sm:pt-8">
        <div className="text-muted-foreground mb-4 flex items-center justify-end gap-2 text-xs font-medium">
          <span
            className="h-2.5 w-2.5 rounded-full transition-colors duration-300"
            style={{ backgroundColor: activeColor }}
          />
          <span>{legendLabels[activeTab]}</span>
        </div>

        {definition ? (
          <div
            className="w-full outline-none [&_.ts-chart-host]:outline-none [&_.ts-chart-surface]:outline-none [&_svg]:outline-none [&_svg:focus]:outline-none [&_svg:focus-visible]:outline-none"
            style={{ height }}
          >
            <Chart
              definition={definition}
              renderer={motionRenderer}
              height={height}
              ariaLabel={`${title} bar chart displaying ${legendLabels[activeTab]} data`}
            />
          </div>
        ) : (
          <div
            className="text-muted-foreground flex w-full items-center justify-center rounded-lg border border-dashed border-border px-6 text-center text-sm"
            style={{ height }}
          >
            {emptyMessage}
          </div>
        )}
      </CardContent>

      {footer ? (
        <div className="border-t border-border px-6 py-4">{footer}</div>
      ) : null}
    </Card>
  );
};

export default BarChartInteractive;
