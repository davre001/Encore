"use client";

import { barY, defineChart, ruleY } from "@tanstack/charts";
import { motion } from "@tanstack/charts/motion";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/react-charts/core";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import { extent, max } from "d3-array";
import { scaleLinear, scaleTime } from "d3-scale";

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
  primaryTab?: BarChartTabConfig;
  secondaryTab?: BarChartTabConfig;
  referenceY?: number;
  referenceLabel?: string;
  headerAction?: ReactNode;
  footer?: ReactNode;
  height?: number;
  className?: string;
  emptyMessage?: string;
}

const HALF_DAY_MS = 12 * 60 * 60 * 1000;

const motionRenderer = motion({
  initial: "always",
  transition: { type: "spring", stiffness: 140, damping: 16, mass: 0.8 },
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
  primaryTab = { label: "Views", color: "var(--chart-1)" },
  secondaryTab = { label: "Uploads", color: "var(--chart-2)" },
  referenceY,
  referenceLabel,
  headerAction,
  footer,
  height = 280,
  className,
  emptyMessage = "No activity recorded in this range yet.",
}: BarChartInteractiveProps) => {
  const [activeTab, setActiveTab] = useState<MetricTab>("primary");

  const showReference =
    typeof referenceY === "number" && referenceY > 0 && activeTab === "primary";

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

    const [rawMin, rawMax] = extent(data, (d) => d.date);
    if (!rawMin || !rawMax) return null;

    const xDomain: [Date, Date] =
      rawMin.getTime() === rawMax.getTime()
        ? [
            new Date(rawMin.getTime() - HALF_DAY_MS),
            new Date(rawMax.getTime() + HALF_DAY_MS),
          ]
        : [rawMin, rawMax];

    const activeColor = chartConfig[activeTab].color ?? "var(--chart-1)";
    const dataMax = max(data, (d) => d[activeTab]) ?? 0;
    const yMax = showReference ? Math.max(dataMax, referenceY) : dataMax;
    const yUpper = computeYUpperBound(yMax);

    const barMark = barY(data, {
      id: "activity-bar",
      key: (d) => d.date.toISOString(),
      x: (d) => d.date,
      y: (d) => d[activeTab],
      fill: activeColor,
      radius: 2,
    });

    const marks = showReference
      ? [
          barMark,
          ruleY([referenceY], {
            id: "median-rule",
            y: (d) => d,
            stroke: "var(--muted-foreground)",
            strokeOpacity: 0.65,
            strokeWidth: 1.5,
            strokeDasharray: "4 4",
          }),
        ]
      : [barMark];

    return defineChart(
      {
        renderer: motionRenderer,
        motion: {
          transition: {
            type: "spring",
            stiffness: 140,
            damping: 16,
            mass: 0.8,
          },
        },
        marks,
        scales: {
          x: {
            scale: scaleTime().domain(xDomain),
          },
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
            if (!barPoint || !datum) return { rows: [] };

            const dateText = formatTooltipDate(barPoint.xValue);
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
  }, [activeTab, chartConfig, data, referenceY, showReference]);

  const activeColor = chartConfig[activeTab].color ?? "var(--chart-1)";

  return (
    <Card className={cn("gap-0 py-4 sm:py-0", className)}>
      <CardHeader className="flex flex-col items-stretch border-b p-0! gap-0 min-h-0 flex-nowrap sm:flex-row">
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
              className="data-[active=true]:bg-muted/50 hover:bg-muted/30 flex flex-1 cursor-pointer flex-col justify-center gap-1 border-t border-border px-6 py-4 text-left transition-colors even:border-l sm:border-t-0 sm:border-l sm:px-7 sm:py-6"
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
        <div className="text-muted-foreground mb-4 flex flex-wrap items-center justify-end gap-4 text-xs font-medium">
          {showReference && referenceLabel ? (
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block w-4 border-t border-dashed border-muted-foreground/80"
              />
              <span>{referenceLabel}</span>
            </div>
          ) : null}
          <div className="flex items-center gap-2">
            <span
              className="h-2.5 w-2.5 rounded-full transition-colors duration-300"
              style={{ backgroundColor: activeColor }}
            />
            <span>{legendLabels[activeTab]}</span>
          </div>
        </div>

        {definition ? (
          <div className="w-full" style={{ height }}>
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
