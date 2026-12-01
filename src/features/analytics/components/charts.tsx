"use client";

import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/**
 * The two chart forms the analytics pages use. Both only draw: every number
 * they show was computed on the server and arrives as plain data.
 *
 * Conventions
 * - A distribution (counts per status, per department) is one series, so it
 *   is one hue; the category is named on the axis, never by colour.
 * - A chart over time has at most three series, in a fixed colour order from
 *   a palette validated for colour-vision deficiency in both themes. A legend
 *   names them, and each has its own dash pattern so colour is not the only
 *   difference.
 * - Text uses the text tokens, never a series colour.
 * - Every chart is accompanied, by its caller, by the same data as a table.
 */

const axisTick = { fill: "var(--muted-foreground)", fontSize: 12 };
const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"] as const;
const SERIES_DASHES = [undefined, "6 3", "2 3"] as const;

function TooltipBox({ title, rows }: { title: string; rows: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium">{title}</p>
      <ul className="mt-1 space-y-0.5">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center gap-2">
            {row.color ? <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: row.color }} /> : null}
            <span className="text-muted-foreground">{row.label}</span>
            <span className="ml-auto pl-3 font-medium tabular">{row.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface CategoryDatum {
  key: string;
  label: string;
  value: number;
  /** Where the bar leads. A bar without one is not clickable. */
  href?: string;
}

/** Horizontal bars for a distribution. Clicking a bar opens the records behind it. */
export function CategoryBarChart({ data, unit, label }: { data: CategoryDatum[]; unit: string; label: string }) {
  const router = useRouter();
  const longest = data.reduce((max, datum) => Math.max(max, datum.label.length), 0);

  return (
    <div role="img" aria-label={label} style={{ height: data.length * 38 + 16 }} data-testid="category-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 40, bottom: 4, left: 4 }} barCategoryGap={8}>
          <XAxis type="number" hide allowDecimals={false} domain={[0, (max: number) => Math.max(1, max)]} />
          <YAxis
            type="category"
            dataKey="label"
            width={Math.min(180, Math.max(80, longest * 7.5 + 16))}
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            interval={0}
          />
          <Tooltip
            cursor={{ fill: "var(--muted)", opacity: 0.5 }}
            content={({ active, payload }) => {
              const datum = active ? (payload?.[0]?.payload as CategoryDatum | undefined) : undefined;
              return datum ? <TooltipBox title={datum.label} rows={[{ label: unit, value: String(datum.value) }]} /> : null;
            }}
          />
          <Bar
            dataKey="value"
            fill="var(--chart-1)"
            radius={[0, 4, 4, 0]}
            maxBarSize={22}
            isAnimationActive={false}
            onClick={(entry) => {
              const href = (entry as unknown as { payload?: CategoryDatum }).payload?.href;
              if (href) router.push(href);
            }}
          >
            {data.map((datum) => (
              <Cell key={datum.key} cursor={datum.href ? "pointer" : "default"} />
            ))}
            <LabelList dataKey="value" position="right" fill="var(--foreground)" fontSize={12} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface SeriesDefinition {
  key: string;
  label: string;
}

export interface TimePoint {
  bucket: string;
  label: string;
  values: Record<string, number>;
  /** Exact text for each value (money with its currency). Counts need none. */
  display?: Record<string, string>;
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** Lines over time, one y-axis, at most three series. */
export function TimeSeriesChart({ points, series, label, wholeNumbers = true }: { points: TimePoint[]; series: SeriesDefinition[]; label: string; wholeNumbers?: boolean }) {
  const shown = series.slice(0, SERIES_COLORS.length);
  const data = points.map((point) => ({ ...point.values, label: point.label, bucket: point.bucket }));
  const sparse = points.length <= 31;

  return (
    <div role="img" aria-label={label} className="h-64" data-testid="series-chart">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--border)" }} interval="preserveStartEnd" minTickGap={24} />
          <YAxis
            tick={axisTick}
            tickLine={false}
            axisLine={false}
            width={44}
            allowDecimals={!wholeNumbers}
            tickFormatter={(value: number) => compact.format(value)}
            domain={[0, (max: number) => Math.max(1, max)]}
          />
          <Tooltip
            cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }}
            content={({ active, label: bucketLabel }) => {
              const point = active ? points.find((candidate) => candidate.label === bucketLabel) : undefined;
              if (!point) return null;
              return (
                <TooltipBox
                  title={point.label}
                  rows={shown.map((definition, index) => ({
                    label: definition.label,
                    value: point.display?.[definition.key] ?? String(point.values[definition.key] ?? 0),
                    color: SERIES_COLORS[index],
                  }))}
                />
              );
            }}
          />
          {shown.length > 1 ? (
            <Legend verticalAlign="top" align="right" height={28} iconType="plainline" itemSorter={null} formatter={(value: string) => <span className="text-xs text-foreground">{value}</span>} />
          ) : null}
          {shown.map((definition, index) => (
            <Line
              key={definition.key}
              type="linear"
              dataKey={definition.key}
              name={definition.label}
              stroke={SERIES_COLORS[index]}
              strokeWidth={2}
              strokeDasharray={SERIES_DASHES[index]}
              dot={sparse ? { r: 3, strokeWidth: 0, fill: SERIES_COLORS[index] } : false}
              activeDot={{ r: 5, stroke: "var(--card)", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
