import { describe, expect, it } from "vitest";

import { ROLES } from "@/server/rbac/roles";

import { analyticsAccess, canExport, EXPORT_REPORTS } from "./access";
import { compare, describeComparison, rate } from "./compare";
import { csvCell, csvFileName, csvRow, trusted } from "./csv";
import {
  addDays,
  bucketLabel,
  bucketsBetween,
  bucketStart,
  bucketUnit,
  dayBounds,
  daysBetween,
  describeRange,
  instantBounds,
  isDay,
  MAX_BUCKETS,
  MAX_RANGE_DAYS,
  rangeQuery,
  resolveRange,
} from "./range";

const TODAY = "2026-03-15";

describe("resolveRange", () => {
  it("defaults to the last 30 days, both ends included, with the 30 days before as the comparison", () => {
    const range = resolveRange({}, TODAY);
    expect(range).toEqual({
      preset: "30d",
      from: "2026-02-14",
      to: "2026-03-15",
      days: 30,
      previous: { from: "2026-01-15", to: "2026-02-13" },
      today: TODAY,
    });
  });

  it.each([
    ["7d", "2026-03-09", 7, { from: "2026-03-02", to: "2026-03-08" }],
    ["90d", "2025-12-16", 90, { from: "2025-09-17", to: "2025-12-15" }],
    ["year", "2026-01-01", 74, { from: "2025-10-19", to: "2025-12-31" }],
  ] as const)("resolves %s", (preset, from, days, previous) => {
    expect(resolveRange({ range: preset }, TODAY)).toMatchObject({ preset, from, to: TODAY, days, previous });
  });

  it("all time has no start and no previous period", () => {
    expect(resolveRange({ range: "all" }, TODAY)).toEqual({ preset: "all", from: null, to: TODAY, days: null, previous: null, today: TODAY });
  });

  it("the previous period is always the same length and ends the day before", () => {
    for (const query of [{ range: "7d" }, { range: "30d" }, { range: "90d" }, { range: "year" }, { range: "custom", from: "2024-02-28", to: "2024-03-01" }]) {
      const range = resolveRange(query, TODAY);
      expect(daysBetween(range.previous!.from, range.previous!.to)).toBe(range.days);
      expect(addDays(range.previous!.to, 1)).toBe(range.from);
    }
  });

  it("a custom range uses its dates, and a reversed one is put the right way round", () => {
    expect(resolveRange({ range: "custom", from: "2026-01-10", to: "2026-01-20" }, TODAY)).toMatchObject({ preset: "custom", from: "2026-01-10", to: "2026-01-20", days: 11 });
    expect(resolveRange({ range: "custom", from: "2026-01-20", to: "2026-01-10" }, TODAY)).toMatchObject({ from: "2026-01-10", to: "2026-01-20" });
    // A single day is a valid range; it crosses a leap day correctly.
    expect(resolveRange({ range: "custom", from: "2024-02-29", to: "2024-02-29" }, TODAY)).toMatchObject({ days: 1, previous: { from: "2024-02-28", to: "2024-02-28" } });
  });

  it("anything invalid is normalised to the default, never trusted", () => {
    const fallback = resolveRange({}, TODAY);
    for (const query of [
      { range: "custom" },
      { range: "custom", from: "2026-02-30", to: "2026-03-01" },
      { range: "custom", from: "2026-01-01", to: "tomorrow" },
      { range: "custom", from: "2026-01-01'; DROP TABLE tasks;--", to: "2026-01-02" },
      { range: "custom", from: "01/02/2026", to: "2026-01-02" },
      { range: "forever" },
      { range: "" },
      { range: 30 },
      { range: { $ne: null } },
      { range: ["nonsense"] },
    ]) {
      expect(resolveRange(query, TODAY), JSON.stringify(query)).toEqual(fallback);
    }
    // Repeated parameters: the first is used.
    expect(resolveRange({ range: ["7d", "all"] }, TODAY).preset).toBe("7d");
  });

  it("a custom range longer than ten years keeps its end and is cut at the start", () => {
    const range = resolveRange({ range: "custom", from: "1990-01-01", to: "2026-01-01" }, TODAY);
    expect(range.to).toBe("2026-01-01");
    expect(range.days).toBe(MAX_RANGE_DAYS);
  });

  it("rangeQuery reproduces the range and leaves the default out", () => {
    expect(rangeQuery(resolveRange({}, TODAY))).toEqual({});
    expect(rangeQuery(resolveRange({ range: "90d" }, TODAY))).toEqual({ range: "90d" });
    const custom = resolveRange({ range: "custom", from: "2026-01-10", to: "2026-01-20" }, TODAY);
    expect(rangeQuery(custom)).toEqual({ range: "custom", from: "2026-01-10", to: "2026-01-20" });
    expect(resolveRange(rangeQuery(custom), TODAY)).toEqual(custom);
  });
});

describe("dates are UTC days", () => {
  it("recognises real days only", () => {
    expect(isDay("2024-02-29")).toBe(true);
    for (const value of ["2026-02-29", "2026-13-01", "2026-1-1", "20260101", "", null, undefined, 20260101, "2026-01-01T00:00:00Z"]) expect(isDay(value)).toBe(false);
  });

  it("a timestamp range runs from the first instant of the first day to the first instant after the last", () => {
    const bounds = instantBounds({ from: "2026-03-01", to: "2026-03-31" });
    expect(bounds.gte?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(bounds.lt.toISOString()).toBe("2026-04-01T00:00:00.000Z");
    // 23:59:59.999 on the last day is inside; midnight after it is not.
    expect(new Date("2026-03-31T23:59:59.999Z") < bounds.lt).toBe(true);
    expect(new Date("2026-04-01T00:00:00.000Z") < bounds.lt).toBe(false);
    expect(instantBounds({ from: null, to: "2026-03-31" })).toEqual({ lt: new Date("2026-04-01T00:00:00.000Z") });
  });

  it("a date range includes both days", () => {
    expect(dayBounds({ from: "2026-03-01", to: "2026-03-31" })).toEqual({ gte: new Date("2026-03-01T00:00:00.000Z"), lte: new Date("2026-03-31T00:00:00.000Z") });
    expect(dayBounds({ from: null, to: "2026-03-31" })).toEqual({ lte: new Date("2026-03-31T00:00:00.000Z") });
  });

  it("describes a range in words", () => {
    expect(describeRange({ from: "2026-03-01", to: "2026-03-31" })).toBe("1 Mar 2026 to 31 Mar 2026");
    expect(describeRange({ from: null, to: "2026-03-31" })).toBe("All time up to 31 Mar 2026");
  });
});

describe("buckets", () => {
  it("chooses days up to a month, weeks up to half a year, months beyond and for all time", () => {
    expect(bucketUnit(resolveRange({ range: "7d" }, TODAY))).toBe("day");
    expect(bucketUnit(resolveRange({ range: "30d" }, TODAY))).toBe("day");
    expect(bucketUnit(resolveRange({ range: "90d" }, TODAY))).toBe("week");
    expect(bucketUnit(resolveRange({ range: "custom", from: "2025-01-01", to: "2025-12-31" }, TODAY))).toBe("month");
    expect(bucketUnit(resolveRange({ range: "all" }, TODAY))).toBe("month");
  });

  it("weeks start on Monday, as PostgreSQL's date_trunc does", () => {
    expect(bucketStart("2026-03-15", "week")).toBe("2026-03-09"); // a Sunday belongs to the week of the Monday before
    expect(bucketStart("2026-03-09", "week")).toBe("2026-03-09");
    expect(bucketStart("2026-03-16", "week")).toBe("2026-03-16");
    expect(bucketStart("2026-03-15", "month")).toBe("2026-03-01");
    expect(bucketStart("2026-03-15", "day")).toBe("2026-03-15");
  });

  it("lists every bucket of a range, including empty ones, across month and year ends", () => {
    expect(bucketsBetween("2026-02-27", "2026-03-02", "day")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(bucketsBetween("2025-11-15", "2026-02-01", "month")).toEqual(["2025-11-01", "2025-12-01", "2026-01-01", "2026-02-01"]);
    expect(bucketsBetween("2026-03-01", "2026-03-15", "week")).toEqual(["2026-02-23", "2026-03-02", "2026-03-09"]);
    expect(bucketsBetween("2026-03-15", "2026-03-15", "day")).toEqual(["2026-03-15"]);
  });

  it("never returns more than the cap, keeping the most recent", () => {
    const buckets = bucketsBetween("2000-01-01", "2026-03-15", "month");
    expect(buckets).toHaveLength(MAX_BUCKETS);
    expect(buckets.at(-1)).toBe("2026-03-01");
  });

  it("labels buckets", () => {
    expect(bucketLabel("2026-03-03", "day")).toBe("3 Mar");
    expect(bucketLabel("2026-03-02", "week")).toBe("Wk of 2 Mar");
    expect(bucketLabel("2026-03-01", "month")).toBe("Mar 2026");
  });
});

describe("compare", () => {
  it("has no comparison without a previous period", () => {
    expect(compare(5, null)).toBeNull();
    expect(describeComparison(null, "x")).toBe("No earlier period to compare with");
  });

  it("reports the size of a rise or fall relative to the previous figure, to one decimal, rounded half up", () => {
    expect(compare(150, 100)).toEqual({ change: "up", percent: "50.0" });
    expect(compare(50, 100)).toEqual({ change: "down", percent: "50.0" });
    expect(compare(2, 3)).toEqual({ change: "down", percent: "33.3" });
    expect(compare(3, 2)).toEqual({ change: "up", percent: "50.0" });
    expect(compare(1, 3)).toEqual({ change: "down", percent: "66.7" });
    expect(compare(10005, 10000)).toEqual({ change: "up", percent: "0.1" }); // 0.05 rounds up
    expect(compare(10004, 10000)).toEqual({ change: "up", percent: "0.0" });
    expect(compare(0, 7)).toEqual({ change: "down", percent: "100.0" });
    expect(compare(700, 7)).toEqual({ change: "up", percent: "9900.0" });
  });

  it("a previous figure of zero gives no percentage: no division by zero, no infinity, no 100%", () => {
    expect(compare(4, 0)).toEqual({ change: "new", percent: null });
    expect(compare(0, 0)).toEqual({ change: "none", percent: null });
    expect(describeComparison(compare(4, 0), "1 Feb 2026 to 28 Feb 2026")).toContain("no percentage");
  });

  it("equal non-zero figures are the same, not a 0% rise", () => {
    expect(compare(9, 9)).toEqual({ change: "same", percent: null });
  });

  it("is exact for money in minor units far beyond what a float can hold", () => {
    expect(compare(9_007_199_254_740_993n * 3n, 9_007_199_254_740_993n * 2n)).toEqual({ change: "up", percent: "50.0" });
    expect(compare(999_999_999_999n, 1_000_000_000_000n)).toEqual({ change: "down", percent: "0.0" });
  });

  it("a rate of nothing is undefined, not zero", () => {
    expect(rate(0, 0)).toBeNull();
    expect(rate(0, 5)).toBe("0.0");
    expect(rate(2, 3)).toBe("66.7");
    expect(rate(5, 5)).toBe("100.0");
    expect(rate(1, 8)).toBe("12.5");
  });
});

describe("CSV", () => {
  it("writes plain values as they are", () => {
    expect(csvRow(["Design review", 3, null, undefined, trusted("2026-03-01")])).toBe("Design review,3,,,2026-03-01\r\n");
  });

  it("quotes commas, quotes and line breaks, doubling inner quotes", () => {
    expect(csvCell("Smith, Jones")).toBe('"Smith, Jones"');
    expect(csvCell('The "big" one')).toBe('"The ""big"" one"');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell("line one\r\nline two")).toBe('"line one\r\nline two"');
    expect(csvCell(" padded ")).toBe('" padded "');
  });

  it.each([
    ["=1+1", "'=1+1"],
    ['=HYPERLINK("http://evil.test","Click")', `"'=HYPERLINK(""http://evil.test"",""Click"")"`],
    ["+1234", "'+1234"],
    ["-1+2", "'-1+2"],
    ["@SUM(A1:A2)", "'@SUM(A1:A2)"],
    ["=cmd|' /C calc'!A0", "'=cmd|' /C calc'!A0"],
    ["  =1+1", "'  =1+1"],
    ["\t=1+1", "'\t=1+1"],
    ["\r=1+1", `"'\r=1+1"`],
    ["\n=1+1", `"'\n=1+1"`],
  ])("neutralises the formula %j", (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });

  it("leaves ordinary text that merely contains those characters alone", () => {
    expect(csvCell("Q1 - planning")).toBe("Q1 - planning");
    expect(csvCell("a=b")).toBe("a=b");
    expect(csvCell("user@example.test")).toBe("user@example.test");
    expect(csvCell("3+4")).toBe("3+4");
  });

  it("does not turn the application's own figures into text, and drops NUL", () => {
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(trusted("-12.50"))).toBe("-12.50");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe("");
    expect(csvCell("a\u0000b")).toBe("ab");
    expect(csvCell("\u0000=1+1")).toBe("'=1+1");
  });

  it("builds file names from fixed parts", () => {
    expect(csvFileName("tasks", { from: "2026-03-01", to: "2026-03-31" })).toBe("nexus-tasks-2026-03-01-to-2026-03-31.csv");
    expect(csvFileName("finance", { from: null, to: "2026-03-31" })).toBe("nexus-finance-all-to-2026-03-31.csv");
  });
});

describe("analyticsAccess: the visibility matrix", () => {
  it("is exactly this", () => {
    expect(Object.fromEntries(ROLES.map((role) => [role, analyticsAccess(role)]))).toEqual({
      OWNER: { projects: "all", workload: "team", workforce: true, membershipChanges: true, invoices: true, expenses: "all" },
      ADMIN: { projects: "all", workload: "team", workforce: true, membershipChanges: true, invoices: true, expenses: "all" },
      MANAGER: { projects: "own", workload: "team", workforce: true, membershipChanges: false, invoices: true, expenses: "all" },
      EMPLOYEE: { projects: "own", workload: "self", workforce: false, membershipChanges: false, invoices: false, expenses: "own" },
    });
  });

  it("exports follow the sections", () => {
    const allowed = Object.fromEntries(ROLES.map((role) => [role, EXPORT_REPORTS.filter((report) => canExport(role, report))]));
    expect(allowed).toEqual({
      OWNER: ["projects", "tasks", "workforce", "finance"],
      ADMIN: ["projects", "tasks", "workforce", "finance"],
      MANAGER: ["projects", "tasks", "workforce", "finance"],
      EMPLOYEE: ["projects", "tasks"],
    });
  });
});
