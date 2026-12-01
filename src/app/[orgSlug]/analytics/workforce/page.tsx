import type { Metadata } from "next";
import Link from "next/link";

import { CategoryBarChart, TimeSeriesChart } from "@/features/analytics/components/charts";
import { ChartCard, ComparisonNote, count, DataTable, ExportLink, Kpi, KpiGrid, RangeFilter, withRange } from "@/features/analytics/components/parts";
import { linkClass } from "@/features/finance/components/display";
import { PermissionDenied } from "@/features/projects/components/states";
import { analyticsAccess } from "@/server/analytics/access";
import { describeRange, resolveRange } from "@/server/analytics/range";
import { getWorkforceAnalytics } from "@/server/analytics/workforce";
import { todayUtc } from "@/server/finance/shared";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Workforce analytics" };

export default async function WorkforceAnalyticsPage({ params, searchParams }: PageProps<"/[orgSlug]/analytics/workforce">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const path = `/${slug}/analytics/workforce`;

  if (!analyticsAccess(context.role).workforce) {
    return (
      <PermissionDenied title="Workforce analytics are not available for your role" backHref={`/${slug}/analytics`} backLabel="Back to your analytics">
        Owners, admins and managers can see how the organization is staffed. Your analytics cover your own projects, tasks and expenses.
      </PermissionDenied>
    );
  }

  const range = resolveRange(await searchParams, todayUtc());
  const report = await getWorkforceAnalytics(context, range, { detail: true });
  const employees = `/${slug}/employees`;
  const period = describeRange(range);
  const series = report.joinedSeries?.points ?? [];
  const departmentHref = (row: { departmentId: string | null; name: string }) =>
    row.departmentId ? `${employees}?department=${row.departmentId}` : row.name === "No department" ? `${employees}?department=none` : `/${slug}/departments`;

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Workforce analytics</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Counts of people by department and role. Headcounts are of active members; nobody is named here.
          </p>
        </div>
        <ExportLink slug={slug} report="workforce" range={range} label="Export headcount (CSV)" />
      </header>

      <RangeFilter path={path} range={range} />

      <KpiGrid label="Workforce">
        <Kpi label="Active employees" value={count(report.active)} basis="As of today" href={employees} testId="kpi-active-employees" />
        <Kpi label="Departments" value={count(report.departments)} basis="As of today, not archived" href={`/${slug}/departments`} testId="kpi-departments" />
        <Kpi
          label="Suspended members"
          value={report.suspended === null ? null : count(report.suspended)}
          basis={report.suspended === null ? "Visible to owners and admins" : "As of today"}
          href={report.suspended === null ? undefined : `${employees}?status=SUSPENDED`}
          testId="kpi-suspended"
        />
        <Kpi label="People joined" value={report.joined ? count(report.joined.current) : null} basis={report.joined ? `Joined ${period}` : "Visible to owners and admins"} testId="kpi-joined">
          {report.joined ? <ComparisonNote comparison={report.joined.comparison} range={range} /> : null}
        </Kpi>
        {report.removed ? (
          <Kpi label="People removed" value={count(report.removed.current)} basis={`Removed ${period}, and still removed`} href={`${employees}?status=REMOVED`} testId="kpi-removed">
            <ComparisonNote comparison={report.removed.comparison} range={range} />
          </Kpi>
        ) : null}
      </KpiGrid>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          testId="workforce-by-department"
          title="Active employees by department"
          definition={`As of today. A person belongs to at most one department.${report.departmentsFolded > 0 ? ` The ${report.departmentsFolded} smallest departments are shown together; the export lists every one.` : ""}`}
          empty={report.active === 0}
          tableOpen
          chart={
            <CategoryBarChart
              label="Active employees in each department"
              unit="Active employees"
              data={report.byDepartment.map((row) => ({ key: `${row.departmentId ?? row.name}`, label: row.name, value: row.count, href: departmentHref(row) }))}
            />
          }
          table={
            <DataTable
              testId="workforce-by-department-table"
              caption="Active employees by department"
              columns={[{ label: "Department" }, { label: "Active employees", numeric: true }]}
              rows={report.byDepartment.map((row) => [
                <Link key={`${row.departmentId ?? row.name}`} href={departmentHref(row)} className={linkClass}>
                  {row.name}
                </Link>,
                count(row.count),
              ])}
            />
          }
        />

        <ChartCard
          testId="workforce-by-role"
          title="Active employees by role"
          definition="As of today. The role is the organization role, which decides what a person may do."
          empty={report.active === 0}
          tableOpen
          chart={
            <CategoryBarChart
              label="Active employees in each role"
              unit="Active employees"
              data={report.byRole.map((row) => ({ key: row.role, label: row.label, value: row.count, href: `${employees}?role=${row.role}` }))}
            />
          }
          table={
            <DataTable
              testId="workforce-by-role-table"
              caption="Active employees by role"
              columns={[{ label: "Role" }, { label: "Active employees", numeric: true }]}
              rows={report.byRole.map((row) => [
                <Link key={row.role} href={`${employees}?role=${row.role}`} className={linkClass}>
                  {row.label}
                </Link>,
                count(row.count),
              ])}
            />
          }
        />
      </div>

      {report.joinedSeries ? (
        <ChartCard
          testId="workforce-joined-series"
          title="People joining over time"
          definition={`By the time each membership began, ${period}, one point per ${report.joinedSeries.unit}. Suspensions are not charted: a suspension has no date of its own.`}
          empty={series.every((point) => (point.values.joined ?? 0) === 0)}
          emptyText="Nobody joined in this period."
          chart={<TimeSeriesChart label={`People joining per ${report.joinedSeries.unit}, ${period}`} points={series} series={[{ key: "joined", label: "Joined" }]} />}
          table={
            <DataTable
              testId="workforce-joined-series-table"
              caption="People joining per period"
              columns={[{ label: "Period starting" }, { label: "Joined", numeric: true }]}
              rows={series.map((point) => [point.label, count(point.values.joined ?? 0)])}
            />
          }
        />
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="workforce-limited">
          Suspended members, and who joined or left, are visible to owners and admins. <Link href={withRange(`/${slug}/analytics`, range)} className={linkClass}>Back to the overview</Link>.
        </p>
      )}
    </div>
  );
}
