import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { CategoryBarChart, TimeSeriesChart } from "@/features/analytics/components/charts";
import { ChartCard, ComparisonNote, count, DataTable, ExportLink, Kpi, KpiGrid, percent, RangeFilter, SectionHeading } from "@/features/analytics/components/parts";
import { formatDay, linkClass } from "@/features/finance/components/display";
import { EmptyState } from "@/features/projects/components/states";
import { describeRange, resolveRange } from "@/server/analytics/range";
import { getProjectAnalytics, PROGRESS_ROWS } from "@/server/analytics/work";
import { todayUtc } from "@/server/finance/shared";
import { projectStatusLabels } from "@/server/rbac/projects";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Project analytics" };

export default async function ProjectAnalyticsPage({ params, searchParams }: PageProps<"/[orgSlug]/analytics/projects">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const range = resolveRange(await searchParams, todayUtc());
  const slug = context.organization.slug;
  const path = `/${slug}/analytics/projects`;
  const projectsPath = `/${slug}/projects`;
  const period = describeRange(range);

  const report = await getProjectAnalytics(context, range, { detail: true });
  const series = report.createdSeries?.points ?? [];
  const bands = report.progressBands ?? [];
  const progress = report.progress ?? [];

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Project analytics</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground" data-testid="project-scope">
            {report.scope === "all" ? "Every project of the organization" : "The projects you lead or are a member of"}, archived ones left out:{" "}
            {count(report.total)} in all.
          </p>
        </div>
        <ExportLink slug={slug} report="projects" range={range} label="Export projects (CSV)" />
      </header>

      <RangeFilter path={path} range={range} />

      {report.total === 0 ? (
        <EmptyState title="There are no projects to report on." testId="no-project-analytics">
          {report.scope === "all" ? "Figures appear here once a project exists." : "You are not on any project yet. Figures appear here once you are."}
        </EmptyState>
      ) : (
        <>
          <KpiGrid label="Projects">
            <Kpi label="Active" value={count(report.active)} basis="As of today" href={`${projectsPath}?status=ACTIVE`} testId="kpi-active-projects" />
            <Kpi label="Completed" value={count(report.completed)} basis="As of today, by project status" href={`${projectsPath}?status=COMPLETED`} testId="kpi-completed-projects" />
            <Kpi label="Overdue" value={count(report.overdue)} basis="As of today · past due date and not completed" href="#progress-heading" testId="kpi-overdue-projects" />
            <Kpi label="Created" value={count(report.created.current)} basis={`Created ${period}`} testId="kpi-created-projects">
              <ComparisonNote comparison={report.created.comparison} range={range} />
            </Kpi>
          </KpiGrid>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard
              testId="projects-by-status"
              title="Projects by status"
              definition="As of today. The status is the one set on the project; it is not derived from its tasks."
              empty={false}
              tableOpen
              chart={
                <CategoryBarChart
                  label="Number of projects in each status"
                  unit="Projects"
                  data={report.byStatus.map((row) => ({ key: row.status, label: row.label, value: row.count, href: `${projectsPath}?status=${row.status}` }))}
                />
              }
              table={
                <DataTable
                  testId="projects-by-status-table"
                  caption="Projects by status"
                  columns={[{ label: "Status" }, { label: "Projects", numeric: true }]}
                  rows={report.byStatus.map((row) => [
                    <Link key={row.status} href={`${projectsPath}?status=${row.status}`} className={linkClass}>
                      {row.label}
                    </Link>,
                    count(row.count),
                  ])}
                />
              }
            />

            <ChartCard
              testId="projects-by-progress"
              title="Projects by task progress"
              definition="As of today. Progress is tasks done ÷ tasks not cancelled. A project with no such tasks has no progress figure, rather than 0%."
              empty={false}
              tableOpen
              chart={<CategoryBarChart label="Number of projects in each progress band" unit="Projects" data={bands.map((row) => ({ key: row.band, label: row.label, value: row.count }))} />}
              table={
                <DataTable
                  testId="projects-by-progress-table"
                  caption="Projects by task progress"
                  columns={[{ label: "Progress" }, { label: "Projects", numeric: true }]}
                  rows={bands.map((row) => [row.label, count(row.count)])}
                />
              }
            />
          </div>

          <ChartCard
            testId="projects-created-series"
            title="Projects created over time"
            definition={`By creation time, ${period}, one point per ${report.createdSeries?.unit ?? "day"}. Completions over time are not shown: a project records its status, not when it was completed.`}
            empty={series.every((point) => (point.values.created ?? 0) === 0)}
            emptyText="No projects were created in this period."
            chart={<TimeSeriesChart label={`Projects created per ${report.createdSeries?.unit ?? "day"}, ${period}`} points={series} series={[{ key: "created", label: "Created" }]} />}
            table={
              <DataTable
                testId="projects-created-series-table"
                caption="Projects created per period"
                columns={[{ label: "Period starting" }, { label: "Created", numeric: true }]}
                rows={series.map((point) => [point.label, count(point.values.created ?? 0)])}
              />
            }
          />

          {report.byLead ? (
            <ChartCard
              testId="projects-by-lead"
              title="Projects by lead"
              definition="As of today. Each project has exactly one lead. The ten leads with the most projects."
              empty={report.byLead.length === 0}
              chart={<CategoryBarChart label="Number of projects per lead" unit="Projects" data={report.byLead.map((row) => ({ key: row.memberId, label: row.name, value: row.count }))} />}
              table={
                <DataTable
                  testId="projects-by-lead-table"
                  caption="Projects by lead"
                  columns={[{ label: "Lead" }, { label: "Projects", numeric: true }]}
                  rows={report.byLead.map((row) => [row.name, count(row.count)])}
                />
              }
            />
          ) : null}

          <section aria-labelledby="progress-heading" className="space-y-3">
            <SectionHeading id="progress-heading" title="Progress of projects in flight" />
            <p className="text-xs text-muted-foreground">
              Projects that are not completed, earliest due date first{progress.length === PROGRESS_ROWS ? ` (the first ${PROGRESS_ROWS}; the export has them all)` : ""}.
            </p>
            {progress.length === 0 ? (
              <EmptyState title="Every project is completed." testId="no-projects-in-flight" />
            ) : (
              <div className="rounded-xl border bg-card p-2 sm:p-3">
                <DataTable
                  testId="project-progress-table"
                  caption="Progress of projects that are not completed"
                  columns={[{ label: "Project" }, { label: "Status" }, { label: "Due" }, { label: "Done / tasks", numeric: true }, { label: "Progress", numeric: true }]}
                  rows={progress.map((project) => [
                    <Link key={project.id} href={`${projectsPath}/${project.id}`} className={linkClass}>
                      {project.name}
                    </Link>,
                    projectStatusLabels[project.status],
                    <span key="due" className="inline-flex flex-wrap items-center gap-1.5">
                      {formatDay(project.dueDate)}
                      {project.overdue ? (
                        <Badge variant="outline" className="border-destructive/25 bg-destructive/10 text-destructive">
                          Overdue
                        </Badge>
                      ) : null}
                    </span>,
                    `${count(project.done)} / ${count(project.tasks)}`,
                    percent(project.percent) ?? "No tasks",
                  ])}
                />
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
