import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DataTable, ExportLink, RangeFilter, withRange } from "@/features/analytics/components/parts";
import { formatDay, linkClass, pageNumber, Pagination } from "@/features/finance/components/display";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { describeRange, rangeQuery, resolveRange } from "@/server/analytics/range";
import { EXPORT_MAX_ROWS, listTaskReport, TASK_PERIOD_BASES, TASK_STATES, type TaskReportFilter } from "@/server/analytics/work";
import { todayUtc } from "@/server/finance/shared";
import { isUuid } from "@/server/projects/access";
import { TASK_PRIORITIES, TASK_STATUSES, taskPriorityLabels, taskStatusLabels } from "@/server/rbac/projects";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Task report" };

const basisLabels = { created: "Created in the period", completed: "Completed in the period" } as const;
const stateLabels = { open: "Open", overdue: "Overdue" } as const;

export default async function TaskReportPage({ params, searchParams }: PageProps<"/[orgSlug]/analytics/tasks/report">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const query = await searchParams;
  const range = resolveRange(query, todayUtc());
  const slug = context.organization.slug;
  const path = `/${slug}/analytics/tasks/report`;

  // Every value from the URL is checked against a closed list before it is used. Unknown values are ignored.
  const status = oneOf(query.status, TASK_STATUSES);
  const priority = oneOf(query.priority, TASK_PRIORITIES);
  const state = oneOf(query.state, TASK_STATES);
  const basis = oneOf(query.basis, TASK_PERIOD_BASES);
  const assigneeText = queryText(query.assignee);
  const assignee = assigneeText === "me" || assigneeText === "unassigned" || isUuid(assigneeText) ? assigneeText : undefined;
  const filter: TaskReportFilter = { status, priority, state, basis, assignee };
  const filters = { status, priority, state, basis, assignee };

  const report = await listTaskReport(context, { ...filter, page: pageNumber(queryText(query.page)) }, range);
  const filtered = Boolean(status || priority || state || basis || assignee);
  const first = (report.page - 1) * report.pageSize + 1;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <Link href={withRange(`/${slug}/analytics/tasks`, range)} className={`text-sm ${linkClass}`}>
            ← Task analytics
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">Task report</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            The tasks behind the figures: those in the projects you can see, archived projects left out.
            {basis ? ` Limited to tasks ${basis} ${describeRange(range)}.` : " The period applies only when “Created” or “Completed in the period” is chosen."}
          </p>
        </div>
        <ExportLink slug={slug} report="tasks" range={range} label="Export this list (CSV)" extra={filters} />
      </header>

      <RangeFilter path={path} range={range} keep={filters} />

      <form
        key={[status, priority, state, basis, assignee].join("|")}
        method="get"
        action={path}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter tasks"
      >
        {Object.entries(rangeQuery(range)).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <div className="space-y-1">
          <label htmlFor="basis" className="text-xs text-muted-foreground">
            Period applies to
          </label>
          <NativeSelect id="basis" name="basis" defaultValue={basis ?? ""} className="w-auto">
            <option value="">Nothing (all dates)</option>
            {TASK_PERIOD_BASES.map((value) => (
              <option key={value} value={value}>
                {basisLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="state" className="text-xs text-muted-foreground">
            State
          </label>
          <NativeSelect id="state" name="state" defaultValue={state ?? ""} className="w-auto">
            <option value="">Any</option>
            {TASK_STATES.map((value) => (
              <option key={value} value={value}>
                {stateLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="status" className="text-xs text-muted-foreground">
            Status
          </label>
          <NativeSelect id="status" name="status" defaultValue={status ?? ""} className="w-auto">
            <option value="">Any status</option>
            {TASK_STATUSES.map((value) => (
              <option key={value} value={value}>
                {taskStatusLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="priority" className="text-xs text-muted-foreground">
            Priority
          </label>
          <NativeSelect id="priority" name="priority" defaultValue={priority ?? ""} className="w-auto">
            <option value="">Any priority</option>
            {TASK_PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {taskPriorityLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="assignee" className="text-xs text-muted-foreground">
            Assignee
          </label>
          <NativeSelect id="assignee" name="assignee" defaultValue={assignee ?? ""} className="w-auto">
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="unassigned">Unassigned</option>
            {/* Reached from the workload chart: keep the chosen person selectable without listing everyone. */}
            {assignee && isUuid(assignee) ? <option value={assignee}>The selected person</option> : null}
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline">
          Apply
        </Button>
        {filtered ? (
          <Link href={withRange(path, range)} className={buttonVariants({ variant: "ghost" })}>
            Clear
          </Link>
        ) : null}
      </form>

      {report.items.length === 0 ? (
        <EmptyState title={filtered ? "No tasks match these filters." : "There are no tasks to list."} testId="no-report-tasks">
          {filtered ? "Try a different period or clear the filters." : undefined}
        </EmptyState>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="report-count" aria-live="polite">
            Showing {first}–{first + report.items.length - 1} of {report.total}
            {report.total > EXPORT_MAX_ROWS ? `. The export is limited to the first ${EXPORT_MAX_ROWS.toLocaleString("en")} rows.` : ""}
          </p>
          <div className="rounded-xl border bg-card p-2 sm:p-3">
            <DataTable
              testId="task-report-table"
              caption="Tasks matching the filters"
              columns={[{ label: "Task" }, { label: "Project" }, { label: "Status" }, { label: "Priority" }, { label: "Assignee" }, { label: "Due" }, { label: "Created" }, { label: "Completed" }]}
              rows={report.items.map((task) => [
                <Link key={task.id} href={`/${slug}/projects/${task.projectId}/tasks/${task.id}`} className={linkClass}>
                  {task.title}
                </Link>,
                <Link key="project" href={`/${slug}/projects/${task.projectId}`} className={linkClass}>
                  {task.projectName}
                </Link>,
                taskStatusLabels[task.status],
                taskPriorityLabels[task.priority],
                task.assigneeName ?? <span className="text-muted-foreground">Unassigned</span>,
                <span key="due" className="inline-flex flex-wrap items-center gap-1.5">
                  {formatDay(task.dueDate)}
                  {task.overdue ? (
                    <Badge variant="outline" className="border-destructive/25 bg-destructive/10 text-destructive">
                      Overdue
                    </Badge>
                  ) : null}
                </span>,
                formatDay(task.createdOn),
                task.completedOn ? formatDay(task.completedOn) : <span className="text-muted-foreground">–</span>,
              ])}
            />
          </div>
          <Pagination page={report.page} pageCount={report.pageCount} href={(page) => withRange(path, range, { ...filters, page: page > 1 && page })} testId="report-pagination" />
        </>
      )}
    </div>
  );
}
