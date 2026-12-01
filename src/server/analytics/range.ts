/**
 * The reporting period, resolved from untrusted query parameters.
 *
 * Pure: no database, no clock of its own (today is passed in). Every page,
 * chart, comparison, drill-down link and export of the analytics module gets
 * its period from `resolveRange`, so they cannot disagree about it.
 *
 * Conventions, the same as the finance module:
 * - A period is a pair of calendar days, both inclusive, in UTC.
 * - "Today" is the current UTC day.
 * - A timestamp belongs to the UTC day it falls on.
 */

export const RANGE_PRESETS = ["7d", "30d", "90d", "year", "all", "custom"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export const DEFAULT_PRESET: RangePreset = "30d";

/** A custom range may span at most ten years: enough for any report, and a bound on every query. */
export const MAX_RANGE_DAYS = 3660;

export const rangeLabels: Record<RangePreset, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  year: "This year",
  all: "All time",
  custom: "Custom range",
};

export interface ReportRange {
  preset: RangePreset;
  /** First day, inclusive (YYYY-MM-DD). Null only for "all time". */
  from: string | null;
  /** Last day, inclusive (YYYY-MM-DD). */
  to: string;
  /** Number of days covered. Null for "all time". */
  days: number | null;
  /**
   * The period of equal length immediately before this one, for comparisons.
   * Null for "all time": there is nothing before everything.
   */
  previous: { from: string; to: string } | null;
  /** The day everything "as of now" is as of. */
  today: string;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whether a string is a real calendar day (rejects 2026-02-30 and anything that is not YYYY-MM-DD). */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Midnight UTC at the start of a day. */
export const startOfDay = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

export function addDays(day: string, count: number): string {
  return new Date(startOfDay(day).getTime() + count * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Days from `from` to `to`, counting both. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / MS_PER_DAY) + 1;

const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

function build(preset: RangePreset, from: string, to: string, today: string): ReportRange {
  const days = daysBetween(from, to);
  const previousTo = addDays(from, -1);
  return { preset, from, to, days, previous: { from: addDays(previousTo, -(days - 1)), to: previousTo }, today };
}

/**
 * The period for a request.
 *
 * Anything unrecognised is normalised rather than trusted: an unknown preset
 * becomes the default; a custom range with a missing or impossible date
 * becomes the default; a reversed custom range is put the right way round;
 * one longer than ten years keeps its end and is cut at the start.
 */
export function resolveRange(query: { range?: unknown; from?: unknown; to?: unknown }, today: string): ReportRange {
  const requested = first(query.range);
  const preset = RANGE_PRESETS.includes(requested as RangePreset) ? (requested as RangePreset) : DEFAULT_PRESET;

  switch (preset) {
    case "7d":
      return build(preset, addDays(today, -6), today, today);
    case "30d":
      return build(preset, addDays(today, -29), today, today);
    case "90d":
      return build(preset, addDays(today, -89), today, today);
    case "year":
      return build(preset, `${today.slice(0, 4)}-01-01`, today, today);
    case "all":
      return { preset, from: null, to: today, days: null, previous: null, today };
    case "custom": {
      const from = first(query.from);
      const to = first(query.to);
      if (!isDay(from) || !isDay(to)) return build(DEFAULT_PRESET, addDays(today, -29), today, today);
      const [start, end] = from <= to ? [from, to] : [to, from];
      const bounded = daysBetween(start, end) > MAX_RANGE_DAYS ? addDays(end, -(MAX_RANGE_DAYS - 1)) : start;
      return build(preset, bounded, end, today);
    }
  }
}

/** The query parameters that reproduce a range, for links and exports. Defaults are left out. */
export function rangeQuery(range: ReportRange): Record<string, string> {
  if (range.preset === "custom") return { range: "custom", from: range.from as string, to: range.to };
  return range.preset === DEFAULT_PRESET ? {} : { range: range.preset };
}

/**
 * Bounds for a timestamp column: from the first instant of the first day up
 * to, but not including, the first instant of the day after the last.
 * `gte` is absent for "all time".
 */
export function instantBounds(period: { from: string | null; to: string }): { gte?: Date; lt: Date } {
  return { ...(period.from ? { gte: startOfDay(period.from) } : {}), lt: startOfDay(addDays(period.to, 1)) };
}

/** Bounds for a date column: both days inclusive. */
export function dayBounds(period: { from: string | null; to: string }): { gte?: Date; lte: Date } {
  return { ...(period.from ? { gte: startOfDay(period.from) } : {}), lte: startOfDay(period.to) };
}

// ---------------------------------------------------------------------------
// Buckets for charts over time
// ---------------------------------------------------------------------------

export const BUCKET_UNITS = ["day", "week", "month"] as const;
export type BucketUnit = (typeof BUCKET_UNITS)[number];

/** A chart never has more points than this; a longer series keeps its most recent ones. */
export const MAX_BUCKETS = 120;

/** Daily points up to a month, weekly up to half a year, monthly beyond that and for "all time". */
export function bucketUnit(range: ReportRange): BucketUnit {
  if (range.days === null) return "month";
  if (range.days <= 31) return "day";
  return range.days <= 183 ? "week" : "month";
}

/** The first day of the bucket a day falls in. Weeks start on Monday, as `date_trunc('week')` does. */
export function bucketStart(day: string, unit: BucketUnit): string {
  if (unit === "day") return day;
  if (unit === "month") return `${day.slice(0, 7)}-01`;
  const weekday = (startOfDay(day).getUTCDay() + 6) % 7; // Monday = 0
  return addDays(day, -weekday);
}

function nextBucket(start: string, unit: BucketUnit): string {
  if (unit === "day") return addDays(start, 1);
  if (unit === "week") return addDays(start, 7);
  const year = Number(start.slice(0, 4));
  const month = Number(start.slice(5, 7));
  return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

/**
 * Every bucket from `from` to `to`, in order, so a chart shows a period with
 * nothing in it as zero rather than leaving it out. Capped at MAX_BUCKETS,
 * keeping the most recent.
 */
export function bucketsBetween(from: string, to: string, unit: BucketUnit): string[] {
  const buckets: string[] = [];
  const last = bucketStart(to, unit);
  for (let bucket = bucketStart(from, unit); bucket <= last; bucket = nextBucket(bucket, unit)) {
    buckets.push(bucket);
    if (buckets.length > 5000) break; // unreachable for a bounded range; a guard, not a limit anyone meets
  }
  return buckets.slice(-MAX_BUCKETS);
}

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A short axis label for a bucket: "3 Mar", "Wk of 3 Mar", "Mar 2026". */
export function bucketLabel(bucket: string, unit: BucketUnit): string {
  const month = monthNames[Number(bucket.slice(5, 7)) - 1] ?? "";
  const day = Number(bucket.slice(8, 10));
  if (unit === "month") return `${month} ${bucket.slice(0, 4)}`;
  return unit === "week" ? `Wk of ${day} ${month}` : `${day} ${month}`;
}

/** "1 Mar 2026 to 30 Mar 2026", or "All time up to 30 Mar 2026". */
export function describeRange(period: { from: string | null; to: string }): string {
  const text = (day: string) => `${Number(day.slice(8, 10))} ${monthNames[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
  return period.from ? `${text(period.from)} to ${text(period.to)}` : `All time up to ${text(period.to)}`;
}
