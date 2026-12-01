import Link from "next/link";
import { DownloadIcon, MinusIcon, SparklesIcon, TrendingDownIcon, TrendingUpIcon, type LucideIcon } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { withQuery } from "@/features/finance/components/display";
import { cn } from "@/lib/utils";
import type { ExportReport } from "@/server/analytics/access";
import { describeComparison, type Comparison } from "@/server/analytics/compare";
import { describeRange, RANGE_PRESETS, rangeLabels, rangeQuery, type ReportRange } from "@/server/analytics/range";

/** Server-rendered pieces shared by the analytics pages. No data access here. */

type Query = Record<string, string | number | undefined | null | false>;

/** An address inside or outside analytics that carries the selected period. */
export const withRange = (path: string, range: ReportRange, extra: Query = {}): string => withQuery(path, { ...rangeQuery(range), ...extra });

/**
 * The period control: presets as links, and a small form for a custom range.
 * Everything is a plain link or GET form, so the period lives in the URL and
 * works without JavaScript. `keep` holds the page's other filters, so
 * changing the period does not drop them.
 */
export function RangeFilter({ path, range, keep = {} }: { path: string; range: ReportRange; keep?: Query }) {
  const kept = Object.entries(keep).filter(([, value]) => value !== undefined && value !== null && value !== false && value !== "");
  return (
    <div className="space-y-3" data-testid="range-filter">
      <nav aria-label="Period" className="flex flex-wrap gap-1.5">
        {RANGE_PRESETS.filter((preset) => preset !== "custom").map((preset) => {
          const active = range.preset === preset;
          return (
            <Link
              key={preset}
              href={withQuery(path, { ...keep, range: preset === "30d" ? undefined : preset })}
              aria-current={active ? "true" : undefined}
              data-preset={preset}
              className={cn(buttonVariants({ variant: active ? "default" : "outline", size: "sm" }))}
            >
              {rangeLabels[preset]}
            </Link>
          );
        })}
      </nav>
      <form key={`${range.from}|${range.to}|${range.preset}`} method="get" action={path} className="flex flex-wrap items-end gap-2" aria-label="Custom period">
        <input type="hidden" name="range" value="custom" />
        {kept.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={String(value)} />
        ))}
        <div className="space-y-1">
          <label htmlFor="from" className="text-xs text-muted-foreground">
            From
          </label>
          <Input id="from" name="from" type="date" defaultValue={range.from ?? ""} max={range.today} className="w-auto" />
        </div>
        <div className="space-y-1">
          <label htmlFor="to" className="text-xs text-muted-foreground">
            To
          </label>
          <Input id="to" name="to" type="date" defaultValue={range.to} className="w-auto" />
        </div>
        <Button type="submit" variant={range.preset === "custom" ? "default" : "outline"} size="sm">
          Apply custom range
        </Button>
      </form>
      <p className="text-sm text-muted-foreground" data-testid="range-summary" aria-live="polite">
        Period: <span className="font-medium text-foreground">{describeRange(range)}</span> (UTC days).{" "}
        {range.previous ? `Compared with the ${range.days} days before it, ${describeRange(range.previous)}.` : "All time has no earlier period to compare with."}{" "}
        Figures marked “as of today” do not depend on the period.
      </p>
    </div>
  );
}

const changeIcons: Record<Comparison["change"], LucideIcon> = { up: TrendingUpIcon, down: TrendingDownIcon, same: MinusIcon, new: SparklesIcon, none: MinusIcon };
const changeWords = (comparison: Comparison): string => {
  switch (comparison.change) {
    case "up":
      return `Up ${comparison.percent}%`;
    case "down":
      return `Down ${comparison.percent}%`;
    case "same":
      return "No change";
    case "new":
      return "New this period";
    case "none":
      return "Nothing in either period";
  }
};

/**
 * A comparison in words with an icon. Neutral in colour on purpose: whether
 * "up" is good depends on the figure (more completed tasks, or more overdue
 * invoices), and that judgement is the reader's.
 */
export function ComparisonNote({ comparison, range }: { comparison: Comparison | null; range: ReportRange }) {
  if (comparison === null || range.previous === null) return null;
  const Icon = changeIcons[comparison.change];
  return (
    <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground" title={describeComparison(comparison, describeRange(range.previous))} data-testid="kpi-comparison" data-change={comparison.change}>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>
        {changeWords(comparison)} <span className="sr-only">compared with {describeRange(range.previous)}</span>
        <span aria-hidden="true">vs previous period</span>
      </span>
    </p>
  );
}

/** One headline figure. The whole card is a link when the records behind it can be listed. */
export function Kpi({
  label,
  value,
  basis,
  href,
  testId,
  children,
}: {
  label: string;
  /** Null when the figure is not available to the viewer: shown as such, never as zero. */
  value: string | null;
  /** What the figure covers: "as of today", or the period and the date it is counted by. */
  basis: string;
  href?: string;
  testId: string;
  children?: React.ReactNode;
}) {
  const body = (
    <>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1">
        <span className="text-2xl font-semibold tabular whitespace-nowrap" data-testid={`${testId}-value`}>
          {value ?? "Not available"}
        </span>
        {children}
        <p className="mt-1 text-xs text-muted-foreground">{basis}</p>
      </dd>
    </>
  );
  return href ? (
    <Link href={href} className="block border-r border-b p-4 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset" data-testid={testId}>
      {body}
    </Link>
  ) : (
    <div className="border-r border-b p-4" data-testid={testId}>
      {body}
    </div>
  );
}

export function KpiGrid({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    // Each cell draws its own right and bottom rule; the frame clips the outermost ones. A last row that is
    // not full therefore ends in plain card surface, not in empty boxes.
    <div className="overflow-hidden rounded-xl border bg-card">
      <dl aria-label={label} className="-mr-px -mb-px grid sm:grid-cols-2 lg:grid-cols-4">
        {children}
      </dl>
    </div>
  );
}

export interface TableColumn {
  label: string;
  numeric?: boolean;
}

/** The data behind a chart, as a real table. It is the accessible form of the chart, and what tests read. */
export function DataTable({ caption, columns, rows, testId }: { caption: string; columns: TableColumn[]; rows: React.ReactNode[][]; testId: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm" data-testid={testId}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            {columns.map((column) => (
              <th key={column.label} scope="col" className={cn("px-2 py-1.5 font-medium", column.numeric && "text-right")}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, index) => (
            <tr key={index} className="border-b last:border-0">
              {cells.map((cell, cellIndex) =>
                cellIndex === 0 ? (
                  <th key={cellIndex} scope="row" className="px-2 py-1.5 text-left font-normal break-words">
                    {cell}
                  </th>
                ) : (
                  <td key={cellIndex} className={cn("px-2 py-1.5", columns[cellIndex]?.numeric && "text-right tabular whitespace-nowrap")}>
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A titled chart with its definition, and the same data as a table. When
 * there is nothing to draw the chart is replaced by a sentence saying so;
 * the table is kept either way.
 */
export function ChartCard({
  title,
  definition,
  empty,
  emptyText = "Nothing to show for this period.",
  chart,
  table,
  action,
  testId,
  tableOpen = false,
}: {
  title: string;
  /** What is counted, and by which date. */
  definition: string;
  empty: boolean;
  emptyText?: string;
  chart: React.ReactNode;
  table: React.ReactNode;
  action?: React.ReactNode;
  testId: string;
  /** Show the table expanded (for small tables that are useful at a glance). */
  tableOpen?: boolean;
}) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5" aria-labelledby={`${testId}-title`} data-testid={testId}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={`${testId}-title`} className="text-sm font-semibold">
            {title}
          </h3>
          <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{definition}</p>
        </div>
        {action}
      </div>
      {empty ? (
        <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground" data-testid={`${testId}-empty`}>
          {emptyText}
        </p>
      ) : (
        chart
      )}
      <details open={tableOpen} className="group">
        <summary className="cursor-pointer rounded-sm text-xs text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
          <span className="group-open:hidden">View as table</span>
          <span className="hidden group-open:inline">Hide table</span>
        </summary>
        <div className="mt-2">{table}</div>
      </details>
    </section>
  );
}

/** A link that downloads a report as CSV, for the selected period and filters. */
export function ExportLink({ slug, report, range, label, extra = {} }: { slug: string; report: ExportReport; range: ReportRange; label: string; extra?: Query }) {
  return (
    <a
      href={withRange(`/${slug}/analytics/export/${report}`, range, extra)}
      className={buttonVariants({ variant: "outline", size: "sm" })}
      // A file, not a page: the browser handles it, the client router does not.
      download
      data-testid={`export-${report}`}
    >
      <DownloadIcon aria-hidden="true" />
      {label}
    </a>
  );
}

export function SectionHeading({ id, title, children }: { id: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </div>
  );
}

export const count = (value: number): string => new Intl.NumberFormat("en").format(value);
export const percent = (value: string | null): string | null => (value === null ? null : `${value}%`);
