import type { Metadata } from "next";
import Link from "next/link";

import { CategoryBarChart, TimeSeriesChart } from "@/features/analytics/components/charts";
import { ChartCard, ComparisonNote, count, DataTable, ExportLink, Kpi, KpiGrid, percent, RangeFilter, withRange } from "@/features/analytics/components/parts";
import { linkClass } from "@/features/finance/components/display";
import { EmptyState } from "@/features/projects/components/states";
import { describeRange, resolveRange } from "@/server/analytics/range";
import { getTaskAnalytics } from "@/server/analytics/work";
import { todayUtc } from "@/server/finance/shared";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Task analytics" };

export default async function TaskAnalyticsPage({ params, searchParams }: PageProps<"/[orgSlug]/analytics/tasks">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const range = resolveRange(await searchParams, todayUtc());
  const slug = context.organization.slug;
  const path = `/${slug}/analytics/tasks`;
  const reportPath = `${path}/report`;
  const period = describeRange(range);

  const report = await getTaskAnalytics(context, range, { detail: true });
  const points = report.series?.points ?? [];
  const workload = report.workload ?? [];
  const unit = report.series?.unit ?? "day";

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Task analytics</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground" data-testid="task-scope">
            {report.scope === "all" ? "Tasks in every project of the organization" : "Tasks in the projects you lead or are a member of"}, archived projects left out:{" "}
            {count(report.total)} in all.
          </p>
        </div>
        <Link href={withRange(reportPath, range)} className={linkClass} data-testid="task-report-link">
          Open the task report
        </Link>
      </header>

      <RangeFilter path={path} range={range} />

      {report.total === 0 ? (
        <EmptyState title="There are no tasks to report on." testId="no-task-analytics">
          Figures appear here once the projects you can see have tasks.
        </EmptyState>
      ) : (
        <>
          <KpiGrid label="Tasks">
            <Kpi label="Open" value={count(report.open)} basis="As of today · to do, in progress or in review" href={withRange(reportPath, range, { state: "open" })} testId="kpi-open-tasks" />
            <Kpi
              label="Overdue"
              value={count(report.overdue)}
              basis={`As of today · open and past due${report.overdueRate ? ` · ${percent(report.overdueRate)} of open` : ""}`}
              href={withRange(reportPath, range, { state: "overdue" })}
              testId="kpi-overdue-tasks"
            />
            <Kpi label="Completed" value={count(report.completed.current)} basis={`Completed ${period}`} href={withRange(reportPath, range, { basis: "completed" })} testId="kpi-completed-tasks">
              <ComparisonNote comparison={report.completed.comparison} range={range} />
            </Kpi>
            <Kpi label="Created" value={count(report.created.current)} basis={`Created ${period}`} href={withRange(reportPath, range, { basis: "created" })} testId="kpi-created-tasks">
              <ComparisonNote comparison={report.created.comparison} range={range} />
            </Kpi>
            <Kpi
              label="Completion rate"
              value={percent(report.completionRate) ?? "No tasks to measure"}
              basis={`As of today · ${count(report.done)} done ÷ ${count(report.total - report.cancelled)} not cancelled`}
              testId="kpi-completion-rate"
            />
            <Kpi label="Cancelled" value={count(report.cancelled)} basis="As of today · not counted as completed, nor against the rate" href={withRange(reportPath, range, { status: "CANCELLED" })} testId="kpi-cancelled-tasks" />
          </KpiGrid>

          <ChartCard
            testId="task-series"
            title="Tasks created and completed over time"
            definition={`Created: by creation time. Completed: tasks now done, by completion time (a task reopened later no longer counts). ${period}, one point per ${unit}.`}
            empty={points.every((point) => (point.values.created ?? 0) === 0 && (point.values.completed ?? 0) === 0)}
            emptyText="No tasks were created or completed in this period."
            action={<ExportLink slug={slug} report="tasks" range={range} label="Export tasks (CSV)" />}
            chart={
              <TimeSeriesChart
                label={`Tasks created and completed per ${unit}, ${period}`}
                points={points}
                series={[
                  { key: "created", label: "Created" },
                  { key: "completed", label: "Completed" },
                ]}
              />
            }
            table={
              <DataTable
                testId="task-series-table"
                caption="Tasks created and completed per period"
                columns={[{ label: "Period starting" }, { label: "Created", numeric: true }, { label: "Completed", numeric: true }]}
                rows={points.map((point) => [point.label, count(point.values.created ?? 0), count(point.values.completed ?? 0)])}
              />
            }
          />

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard
              testId="tasks-by-status"
              title="Tasks by status"
              definition="As of today, every task in scope."
              empty={false}
              tableOpen
              chart={
                <CategoryBarChart
                  label="Number of tasks in each status"
                  unit="Tasks"
                  data={report.byStatus.map((row) => ({ key: row.status, label: row.label, value: row.count, href: withRange(reportPath, range, { status: row.status }) }))}
                />
              }
              table={
                <DataTable
                  testId="tasks-by-status-table"
                  caption="Tasks by status"
                  columns={[{ label: "Status" }, { label: "Tasks", numeric: true }]}
                  rows={report.byStatus.map((row) => [
                    <Link key={row.status} href={withRange(reportPath, range, { status: row.status })} className={linkClass}>
                      {row.label}
                    </Link>,
                    count(row.count),
                  ])}
                />
              }
            />

            <ChartCard
              testId="tasks-by-priority"
              title="Open tasks by priority"
              definition="As of today, open tasks only: finished and cancelled work has no priority left to act on."
              empty={report.open === 0}
              emptyText="No tasks are open."
              tableOpen
              chart={
                <CategoryBarChart
                  label="Number of open tasks at each priority"
                  unit="Open tasks"
                  data={report.byPriority.map((row) => ({ key: row.priority, label: row.label, value: row.count, href: withRange(reportPath, range, { state: "open", priority: row.priority }) }))}
                />
              }
              table={
                <DataTable
                  testId="tasks-by-priority-table"
                  caption="Open tasks by priority"
                  columns={[{ label: "Priority" }, { label: "Open tasks", numeric: true }]}
                  rows={report.byPriority.map((row) => [
                    <Link key={row.priority} href={withRange(reportPath, range, { state: "open", priority: row.priority })} className={linkClass}>
                      {row.label}
                    </Link>,
                    count(row.count),
                  ])}
                />
              }
            />
          </div>

          <ChartCard
            testId="task-workload"
            title={report.workloadScope === "team" ? "Open work by assignee" : "Your open work"}
            definition={
              report.workloadScope === "team"
                ? "As of today. Open tasks per person on the projects in scope, the twelve with the most, and tasks nobody is assigned to."
                : "As of today. Only tasks assigned to you: workload by person is for owners, admins and managers."
            }
            empty={workload.length === 0}
            emptyText={report.workloadScope === "team" ? "No tasks are open." : "No open tasks are assigned to you."}
            tableOpen
            chart={
              <CategoryBarChart
                label="Open tasks per assignee"
                unit="Open tasks"
                data={workload.map((row) => ({
                  key: row.memberId ?? "unassigned",
                  label: row.isSelf ? `${row.name} (you)` : row.name,
                  value: row.open,
                  href: withRange(reportPath, range, { state: "open", assignee: row.memberId ?? "unassigned" }),
                }))}
              />
            }
            table={
              <DataTable
                testId="task-workload-table"
                caption="Open and overdue tasks per assignee"
                columns={[{ label: "Assignee" }, { label: "Open", numeric: true }, { label: "Of which overdue", numeric: true }]}
                rows={workload.map((row) => [
                  <Link key={row.memberId ?? "unassigned"} href={withRange(reportPath, range, { state: "open", assignee: row.memberId ?? "unassigned" })} className={linkClass}>
                    {row.isSelf ? `${row.name} (you)` : row.name}
                  </Link>,
                  count(row.open),
                  count(row.overdue),
                ])}
              />
            }
          />
        </>
      )}
    </div>
  );
}
