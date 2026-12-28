import type { AnalyticsRange } from "@/components/charts/WeeklyPostsChart";

export type CalendarPeriod = {
  startMs: number;
  endMs: number;
  prevStartMs: number;
  prevEndMs: number;
  label: string;
  description: string;
  resetHint: string;
};

function startOfDay(input?: number | Date): Date {
  const d = new Date(input ?? Date.now());
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * Compute calendar-aligned period bounds:
 * - "week":   Sunday 00:00 through Saturday 23:59 (resets every Sunday)
 * - "month":  1st of month through last day of month (resets on the 1st)
 * - "6m":     Jan to Jun or Jul to Dec (resets Jan 1 and Jul 1)
 * - "year":   Jan 1 through Dec 31 (resets Jan 1)
 */
export function getCalendarPeriod(
  range: AnalyticsRange,
  nowInput?: number | Date,
): CalendarPeriod {
  const d = startOfDay(nowInput);

  if (range === "week") {
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    const prevStart = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 7);
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      prevStartMs: prevStart.getTime(),
      prevEndMs: start.getTime(),
      label: "This week",
      description: "Sun to Sat (resets every Sunday)",
      resetHint: "Resets Sunday",
    };
  }

  if (range === "month") {
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const prevStart = new Date(d.getFullYear(), d.getMonth() - 1, 1);
    const monthName = start.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
    });
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      prevStartMs: prevStart.getTime(),
      prevEndMs: start.getTime(),
      label: monthName,
      description: `${monthName} (resets on the 1st)`,
      resetHint: "Resets 1st of month",
    };
  }

  if (range === "6m") {
    const halfStartMonth = d.getMonth() < 6 ? 0 : 6;
    const start = new Date(d.getFullYear(), halfStartMonth, 1);
    const end = new Date(d.getFullYear(), halfStartMonth + 6, 1);
    const prevStart = new Date(d.getFullYear(), halfStartMonth - 6, 1);
    const label =
      halfStartMonth === 0
        ? `Jan to Jun ${d.getFullYear()}`
        : `Jul to Dec ${d.getFullYear()}`;
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      prevStartMs: prevStart.getTime(),
      prevEndMs: start.getTime(),
      label,
      description: `${label} (resets Jan 1 and Jul 1)`,
      resetHint: "Resets Jan 1 / Jul 1",
    };
  }

  const start = new Date(d.getFullYear(), 0, 1);
  const end = new Date(d.getFullYear() + 1, 0, 1);
  const prevStart = new Date(d.getFullYear() - 1, 0, 1);
  const label = `${d.getFullYear()}`;
  return {
    startMs: start.getTime(),
    endMs: end.getTime(),
    prevStartMs: prevStart.getTime(),
    prevEndMs: start.getTime(),
    label,
    description: `Calendar year ${label} (resets Jan 1)`,
    resetHint: "Resets Jan 1",
  };
}

export function isInPeriod(
  ts: number | null | undefined,
  startMs: number,
  endMs: number,
): boolean {
  return Boolean(ts && ts >= startMs && ts < endMs);
}

/** 7 daily Date objects for the current Sun to Sat week. */
export function getWeekDays(nowInput?: number | Date): Date[] {
  const period = getCalendarPeriod("week", nowInput);
  const start = new Date(period.startMs);
  return Array.from({ length: 7 }, (_, i) => {
    return new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
  });
}

/** All daily Date objects from the 1st through the last day of the current month. */
export function getMonthDays(nowInput?: number | Date): Date[] {
  const d = startOfDay(nowInput);
  const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return Array.from({ length: daysInMonth }, (_, i) => {
    return new Date(d.getFullYear(), d.getMonth(), i + 1);
  });
}

/** Calendar month start Date objects for the current half-year (6) or year (12). */
export function getPeriodMonths(
  range: "6m" | "year",
  nowInput?: number | Date,
): Date[] {
  const d = startOfDay(nowInput);
  if (range === "6m") {
    const startMonth = d.getMonth() < 6 ? 0 : 6;
    return Array.from({ length: 6 }, (_, i) => {
      return new Date(d.getFullYear(), startMonth + i, 1);
    });
  }
  return Array.from({ length: 12 }, (_, i) => new Date(d.getFullYear(), i, 1));
}
