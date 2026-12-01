import type { Metadata } from "next";

import { TimeSeriesChart } from "@/features/analytics/components/charts";
import { ChartCard, ComparisonNote, count, DataTable, Kpi, KpiGrid, percent, RangeFilter, SectionHeading, withRange } from "@/features/analytics/components/parts";
import { formatMoney } from "@/features/finance/components/display";
import { analyticsAccess } from "@/server/analytics/access";
import { getFinanceAnalytics } from "@/server/analytics/finance";
import { describeRange, resolveRange } from "@/server/analytics/range";
import { getProjectAnalytics, getTaskAnalytics } from "@/server/analytics/work";
import { getWorkforceAnalytics } from "@/server/analytics/workforce";
import { todayUtc } from "@/server/finance/shared";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Analytics" };

export default async function AnalyticsOverviewPage({ params, searchParams }: PageProps<"/[orgSlug]/analytics">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const range = resolveRange(await searchParams, todayUtc());
  const access = analyticsAccess(context.role);
  const slug = context.organization.slug;
  const base = `/${slug}/analytics`;
  const report = `${base}/tasks/report`;
  const period = describeRange(range);

  // Each section is computed only if the viewer may have it; none of them is computed and then hidden.
  const [projects, tasks, workforce, finance] = await Promise.all([
    getProjectAnalytics(context, range),
    getTaskAnalytics(context, range, { detail: true }),
    access.workforce ? getWorkforceAnalytics(context, range) : null,
    getFinanceAnalytics(context, range),
  ]);
  const own = access.projects === "own";
  const points = tasks.series?.points ?? [];
  const quiet = points.every((point) => (point.values.created ?? 0) === 0 && (point.values.completed ?? 0) === 0);

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Analytics</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground" data-testid="analytics-scope">
          {own
            ? `Figures for the projects you are on in ${context.organization.name}, and their tasks. This is your own view, not the whole organization’s.`
            : `Figures for ${context.organization.name}, computed from its records each time this page loads.`}{" "}
          Archived projects are left out.
        </p>
      </header>

      <RangeFilter path={base} range={range} />

      <section aria-labelledby="work-heading" className="space-y-3">
        <SectionHeading id="work-heading" title={own ? "Your projects and tasks" : "Projects and tasks"} />
        <KpiGrid label="Projects and tasks">
          <Kpi label="Active projects" value={count(projects.active)} basis="As of today" href={`/${slug}/projects?status=ACTIVE`} testId="kpi-active-projects" />
          <Kpi label="Completed projects" value={count(projects.completed)} basis="As of today, by project status" href={`/${slug}/projects?status=COMPLETED`} testId="kpi-completed-projects" />
          <Kpi label="Open tasks" value={count(tasks.open)} basis="As of today" href={withRange(report, range, { state: "open" })} testId="kpi-open-tasks" />
          <Kpi
            label="Overdue tasks"
            value={count(tasks.overdue)}
            basis={`As of today${tasks.overdueRate ? ` · ${percent(tasks.overdueRate)} of open tasks` : ""}`}
            href={withRange(report, range, { state: "overdue" })}
            testId="kpi-overdue-tasks"
          />
          <Kpi label="Tasks completed" value={count(tasks.completed.current)} basis={`Completed ${period}`} href={withRange(report, range, { basis: "completed" })} testId="kpi-completed-tasks">
            <ComparisonNote comparison={tasks.completed.comparison} range={range} />
          </Kpi>
          <Kpi label="Tasks created" value={count(tasks.created.current)} basis={`Created ${period}`} href={withRange(report, range, { basis: "created" })} testId="kpi-created-tasks">
            <ComparisonNote comparison={tasks.created.comparison} range={range} />
          </Kpi>
          <Kpi label="Projects created" value={count(projects.created.current)} basis={`Created ${period}`} href={withRange(`${base}/projects`, range)} testId="kpi-created-projects">
            <ComparisonNote comparison={projects.created.comparison} range={range} />
          </Kpi>
          <Kpi
            label="Task completion rate"
            value={percent(tasks.completionRate) ?? "No tasks yet"}
            basis="As of today · done ÷ tasks not cancelled"
            href={withRange(`${base}/tasks`, range)}
            testId="kpi-completion-rate"
          />
        </KpiGrid>
      </section>

      <ChartCard
        testId="overview-task-series"
        title="Tasks created and completed over time"
        definition={`Created: by creation time. Completed: tasks now done, by completion time. ${period}, one point per ${tasks.series?.unit ?? "day"}.`}
        empty={quiet}
        emptyText="No tasks were created or completed in this period."
        chart={
          <TimeSeriesChart
            label={`Tasks created and completed per ${tasks.series?.unit ?? "day"}, ${period}`}
            points={points}
            series={[
              { key: "created", label: "Created" },
              { key: "completed", label: "Completed" },
            ]}
          />
        }
        table={
          <DataTable
            testId="overview-task-series-table"
            caption="Tasks created and completed per period"
            columns={[{ label: "Period starting" }, { label: "Created", numeric: true }, { label: "Completed", numeric: true }]}
            rows={points.map((point) => [point.label, count(point.values.created ?? 0), count(point.values.completed ?? 0)])}
          />
        }
      />

      {workforce ? (
        <section aria-labelledby="people-heading" className="space-y-3">
          <SectionHeading id="people-heading" title="People" />
          <KpiGrid label="People">
            <Kpi label="Active employees" value={count(workforce.active)} basis="As of today" href={`/${slug}/employees`} testId="kpi-active-employees" />
            <Kpi label="Departments" value={count(workforce.departments)} basis="As of today, not archived" href={`/${slug}/departments`} testId="kpi-departments" />
            {workforce.suspended !== null ? (
              <Kpi label="Suspended members" value={count(workforce.suspended)} basis="As of today" href={`/${slug}/employees?status=SUSPENDED`} testId="kpi-suspended" />
            ) : null}
            {workforce.joined ? (
              <Kpi label="People joined" value={count(workforce.joined.current)} basis={`Joined ${period}`} href={withRange(`${base}/workforce`, range)} testId="kpi-joined">
                <ComparisonNote comparison={workforce.joined.comparison} range={range} />
              </Kpi>
            ) : null}
          </KpiGrid>
        </section>
      ) : null}

      <section aria-labelledby="money-heading" className="space-y-3">
        <SectionHeading id="money-heading" title={finance.invoices ? "Finance" : "Your expenses"} />
        <p className="text-xs text-muted-foreground">
          {finance.invoices
            ? "Each currency is reported on its own; amounts in different currencies are never added together or converted. Payments are entered by hand and are not checked against a bank."
            : "Only expenses you filed yourself. Each currency is reported on its own."}
        </p>
        {finance.currencies.map((row) => (
          <div key={row.currency} className="space-y-2" data-testid="overview-currency" data-currency={row.currency}>
            <h3 className="text-sm font-medium">{row.currency}</h3>
            <KpiGrid label={`Finance in ${row.currency}`}>
              {row.invoiced ? (
                <Kpi label="Invoiced" value={formatMoney(row.invoiced.current)} basis={`Issued ${period}`} href={withRange(`${base}/finance`, range)} testId="kpi-invoiced">
                  <ComparisonNote comparison={row.invoiced.comparison} range={range} />
                </Kpi>
              ) : null}
              {row.payments ? (
                <Kpi label="Payments recorded" value={formatMoney(row.payments.current)} basis={`Payment date ${period}`} href={withRange(`${base}/finance`, range)} testId="kpi-payments">
                  <ComparisonNote comparison={row.payments.comparison} range={range} />
                </Kpi>
              ) : null}
              {row.outstanding ? (
                <Kpi label="Outstanding on invoices" value={formatMoney(row.outstanding.amount)} basis="As of today" href={`/${slug}/finance/invoices?view=OUTSTANDING`} testId="kpi-outstanding" />
              ) : null}
              <Kpi
                label={finance.invoices ? "Expenses submitted" : "Expenses you submitted"}
                value={formatMoney(row.expensesSubmitted.current)}
                basis={`Submitted ${period}`}
                href={withRange(`${base}/finance`, range)}
                testId="kpi-expenses-submitted"
              >
                <ComparisonNote comparison={row.expensesSubmitted.comparison} range={range} />
              </Kpi>
              <Kpi
                label={finance.invoices ? "Expenses paid" : "Your expenses paid"}
                value={formatMoney(row.expensesPaid.current)}
                basis={`Marked paid ${period}`}
                href={withRange(`${base}/finance`, range)}
                testId="kpi-expenses-paid"
              >
                <ComparisonNote comparison={row.expensesPaid.comparison} range={range} />
              </Kpi>
            </KpiGrid>
          </div>
        ))}
      </section>
    </div>
  );
}
