/**
 * Comparing a figure with the same figure for the preceding period.
 *
 * Pure, and integer-only: counts and money in minor units are compared as
 * bigints, so a percentage is never the product of floating-point division.
 *
 * The cases that are easy to get wrong are named rather than computed:
 * - no previous period at all ("all time"): there is no comparison;
 * - previous is zero and current is not: the change is real but has no
 *   percentage (anything divided by zero), so it is reported as "new";
 * - both zero: "none", not "0% change", which would suggest there was
 *   something to measure.
 */

export type Change = "up" | "down" | "same" | "new" | "none";

export interface Comparison {
  /**
   * - up / down: the figure moved; `percent` says by how much.
   * - same: both periods had the same non-zero figure.
   * - new: the previous period had nothing and this one has something.
   * - none: neither period had anything.
   */
  change: Change;
  /** The size of the change relative to the previous figure, as text with one decimal ("12.5"). Null unless up or down. */
  percent: string | null;
}

/** Null when there is no previous period to compare with. */
export function compare(current: bigint | number, previous: bigint | number | null): Comparison | null {
  if (previous === null) return null;
  const now = BigInt(current);
  const before = BigInt(previous);

  if (before === 0n) return { change: now === 0n ? "none" : "new", percent: null };
  if (now === before) return { change: "same", percent: null };

  const difference = now > before ? now - before : before - now;
  // Tenths of a percent, rounded half up: difference / before * 1000.
  const tenths = (difference * 2000n + before) / (before * 2n);
  return { change: now > before ? "up" : "down", percent: `${tenths / 10n}.${tenths % 10n}` };
}

/** A sentence for a comparison, naming the period it compares with. */
export function describeComparison(comparison: Comparison | null, previousPeriod: string): string {
  if (comparison === null) return "No earlier period to compare with";
  switch (comparison.change) {
    case "up":
      return `Up ${comparison.percent}% on the previous period (${previousPeriod})`;
    case "down":
      return `Down ${comparison.percent}% on the previous period (${previousPeriod})`;
    case "same":
      return `Same as the previous period (${previousPeriod})`;
    case "new":
      return `Nothing in the previous period (${previousPeriod}), so no percentage`;
    case "none":
      return `Nothing in this period or the previous one (${previousPeriod})`;
  }
}

/**
 * A share as a percentage with one decimal ("66.7"), or null when the whole
 * is zero: a rate of nothing is not 0%, it is undefined.
 */
export function rate(part: number, whole: number): string | null {
  if (whole <= 0) return null;
  const tenths = (BigInt(part) * 2000n + BigInt(whole)) / (BigInt(whole) * 2n);
  return `${tenths / 10n}.${tenths % 10n}`;
}
