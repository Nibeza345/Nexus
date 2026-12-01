import "server-only";

import { db } from "@/server/db/client";
import { visibleProjects, formatDate, isUuid, type Viewer } from "@/server/projects/access";
import {
  OPEN_TASK_STATUSES,
  PROJECT_STATUSES,
  projectStatusLabels,
  TASK_PRIORITIES,
  TASK_STATUSES,
  taskPriorityLabels,
  taskStatusLabels,
  type ProjectStatus,
  type TaskPriority,
  type TaskStatus,
} from "@/server/rbac/projects";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { analyticsAccess } from "./access";
import { compare, rate, type Comparison } from "./compare";
import { csvRow, trusted } from "./csv";
import {
  bucketLabel,
  bucketsBetween,
  bucketUnit,
  instantBounds,
  startOfDay,
  type BucketUnit,
  type ReportRange,
} from "./range";

/**
 * Project and task analytics.
 *
 * Scope. Every query here is limited, in the database, to the organization of
 * the verified TenantContext and to the projects the viewer may see: the
 * filter is `visibleProjects`, the one the project list uses. Archived
 * projects and their tasks are left out everywhere, as the project list
 * leaves them out by default, so a figure and the list it links to agree.
 *
 * Definitions.
 * - A project's status is the one its lead set (PLANNED, ACTIVE, ON_HOLD,
 *   COMPLETED). "Completed projects" counts that status. It is never inferred
 *   from task progress, and progress is never inferred from the status.
 * - A project's progress is tasks DONE divided by tasks that are not
 *   CANCELLED. A project with no such tasks has no progress figure (not 0%).
 * - A project is overdue when it has a due date before today and is not
 *   COMPLETED.
 * - A task is open in TODO, IN_PROGRESS or IN_REVIEW; overdue when it is open
 *   and its due date is before today. Due today is not overdue.
 * - "Completed in the period" counts tasks now DONE whose completion time
 *   falls in the period. A task reopened afterwards no longer counts: the
 *   database keeps a completion time only while a task is DONE.
 * - Completion rate is DONE / (all tasks − CANCELLED). Cancelled work is not
 *   completed work and is not counted against the team either.
 * - Overdue rate is overdue / open.
 *
 * Not reported, because the data cannot support it: projects completed over
 * time (a project has no completion timestamp), and projects by department
 * (a project does not belong to a department).
 */

export interface Flow {
  current: number;
  /** Null when the range has no previous period ("all time"). */
  previous: number | null;
  comparison: Comparison | null;
}

export interface SeriesPoint {
  /** First day of the bucket (YYYY-MM-DD). */
  bucket: string;
  label: string;
  values: Record<string, number>;
}

export interface Series {
  unit: BucketUnit;
  points: SeriesPoint[];
}

const flow = (current: number, previous: number | null): Flow => ({ current, previous, comparison: compare(current, previous) });

const viewerOf = (context: TenantContext): Viewer => ({ memberId: context.membership.id, role: context.role });

/** The projects analytics covers for this viewer: visible, and not archived. */
const projectScope = (context: TenantContext) => ({
  ...visibleProjects(context.organization.id, viewerOf(context)),
  archivedAt: null,
});

const taskScope = (context: TenantContext) => ({
  organizationId: context.organization.id,
  project: projectScope(context),
});

/** The most projects a non-administrator's scope is expanded to for the time-series queries. */
const OWN_PROJECT_LIMIT = 5000;

/**
 * Ids of the projects in scope, for the few queries written in SQL.
 * Null means "every project of the organization" (owners and admins), so no
 * list is built. The ids come from the same Prisma filter as everything else:
 * visibility is decided in one place.
 */
async function scopedProjectIds(context: TenantContext): Promise<string[] | null> {
  if (analyticsAccess(context.role).projects === "all") return null;
  const rows = await db().project.findMany({
    where: projectScope(context),
    select: { id: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: OWN_PROJECT_LIMIT,
  });
  return rows.map((row) => row.id);
}

type BucketRow = { bucket: string; n: number };

/** Turns grouped rows into a gap-free series over the range. */
function toSeries(range: ReportRange, columns: Record<string, BucketRow[]>): Series {
  const unit = bucketUnit(range);
  const seen = Object.values(columns).flatMap((rows) => rows.map((row) => row.bucket));
  const from = range.from ?? seen.sort()[0] ?? range.to;
  const points = bucketsBetween(from, range.to, unit).map((bucket) => ({
    bucket,
    label: bucketLabel(bucket, unit),
    values: Object.fromEntries(Object.entries(columns).map(([name, rows]) => [name, rows.find((row) => row.bucket === bucket)?.n ?? 0])),
  }));
  return { unit, points };
}

// The three time series. Each statement names its organization and its
// project scope itself; every value is a bound parameter.

function tasksCreatedSeries(context: TenantContext, range: ReportRange, ids: string[] | null): Promise<BucketRow[]> {
  const { gte, lt } = instantBounds(range);
  return db().$queryRaw<BucketRow[]>`
    SELECT to_char(date_trunc(${bucketUnit(range)}, t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, count(*)::int AS n
      FROM tasks t
      JOIN projects p ON p.organization_id = t.organization_id AND p.id = t.project_id
     WHERE t.organization_id = ${context.organization.id}::uuid
       AND p.archived_at IS NULL
       AND (${ids === null}::boolean OR t.project_id = ANY(${ids ?? []}::uuid[]))
       AND (${gte ?? null}::timestamptz IS NULL OR t.created_at >= ${gte ?? null}::timestamptz)
       AND t.created_at < ${lt}::timestamptz
     GROUP BY 1 ORDER BY 1`;
}

function tasksCompletedSeries(context: TenantContext, range: ReportRange, ids: string[] | null): Promise<BucketRow[]> {
  const { gte, lt } = instantBounds(range);
  return db().$queryRaw<BucketRow[]>`
    SELECT to_char(date_trunc(${bucketUnit(range)}, t.completed_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, count(*)::int AS n
      FROM tasks t
      JOIN projects p ON p.organization_id = t.organization_id AND p.id = t.project_id
     WHERE t.organization_id = ${context.organization.id}::uuid
       AND p.archived_at IS NULL
       AND (${ids === null}::boolean OR t.project_id = ANY(${ids ?? []}::uuid[]))
       AND t.status = 'DONE' AND t.completed_at IS NOT NULL
       AND (${gte ?? null}::timestamptz IS NULL OR t.completed_at >= ${gte ?? null}::timestamptz)
       AND t.completed_at < ${lt}::timestamptz
     GROUP BY 1 ORDER BY 1`;
}

function projectsCreatedSeries(context: TenantContext, range: ReportRange, ids: string[] | null): Promise<BucketRow[]> {
  const { gte, lt } = instantBounds(range);
  return db().$queryRaw<BucketRow[]>`
    SELECT to_char(date_trunc(${bucketUnit(range)}, p.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, count(*)::int AS n
      FROM projects p
     WHERE p.organization_id = ${context.organization.id}::uuid
       AND p.archived_at IS NULL
       AND (${ids === null}::boolean OR p.id = ANY(${ids ?? []}::uuid[]))
       AND (${gte ?? null}::timestamptz IS NULL OR p.created_at >= ${gte ?? null}::timestamptz)
       AND p.created_at < ${lt}::timestamptz
     GROUP BY 1 ORDER BY 1`;
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export const PROGRESS_BANDS = ["none", "0", "1-49", "50-99", "100"] as const;
export type ProgressBand = (typeof PROGRESS_BANDS)[number];
export const progressBandLabels: Record<ProgressBand, string> = {
  none: "No tasks yet",
  "0": "Not started (0%)",
  "1-49": "1–49%",
  "50-99": "50–99%",
  "100": "All tasks done (100%)",
};

export interface ProjectProgress {
  id: string;
  name: string;
  status: ProjectStatus;
  dueDate: string | null;
  overdue: boolean;
  /** Tasks that are not cancelled. */
  tasks: number;
  done: number;
  /** One decimal, or null when the project has no tasks to measure. */
  percent: string | null;
}

export interface ProjectAnalytics {
  /** Whether these are all the organization's projects, or the ones the viewer is on. */
  scope: "all" | "own";
  total: number;
  byStatus: { status: ProjectStatus; label: string; count: number }[];
  active: number;
  completed: number;
  overdue: number;
  /** Projects created in the period (by creation time). */
  created: Flow;
  /** The rest is present only when `detail` was asked for. */
  createdSeries: Series | null;
  progressBands: { band: ProgressBand; label: string; count: number }[] | null;
  /** Projects per lead, most first. Null without `analytics:view_team`. */
  byLead: { memberId: string; name: string; count: number }[] | null;
  /** The projects needing attention first: not completed, earliest due date first. At most PROGRESS_ROWS. */
  progress: ProjectProgress[] | null;
}

export const PROGRESS_ROWS = 25;
const LEAD_ROWS = 10;

async function progressFor(context: TenantContext, projects: { id: string; name: string; status: ProjectStatus; dueDate: Date | null }[], today: string) {
  if (projects.length === 0) return [];
  const counts = await db().task.groupBy({
    by: ["projectId", "status"],
    where: { organizationId: context.organization.id, projectId: { in: projects.map((project) => project.id) }, status: { not: "CANCELLED" } },
    _count: { _all: true },
  });
  return projects.map((project): ProjectProgress => {
    const own = counts.filter((row) => row.projectId === project.id);
    const tasks = own.reduce((sum, row) => sum + row._count._all, 0);
    const done = own.find((row) => row.status === "DONE")?._count._all ?? 0;
    const dueDate = project.dueDate ? formatDate(project.dueDate) : null;
    return {
      id: project.id,
      name: project.name,
      status: project.status,
      dueDate,
      overdue: project.status !== "COMPLETED" && dueDate !== null && dueDate < today,
      tasks,
      done,
      percent: rate(done, tasks),
    };
  });
}

export async function getProjectAnalytics(context: TenantContext, range: ReportRange, options: { detail?: boolean } = {}): Promise<ProjectAnalytics> {
  assertTenantContext(context);
  const access = analyticsAccess(context.role);
  const where = projectScope(context);
  const today = startOfDay(range.today);

  const [grouped, overdue, created, createdBefore] = await Promise.all([
    db().project.groupBy({ by: ["status"], where, _count: { _all: true } }),
    db().project.count({ where: { ...where, status: { not: "COMPLETED" }, dueDate: { lt: today } } }),
    db().project.count({ where: { ...where, createdAt: instantBounds(range) } }),
    range.previous ? db().project.count({ where: { ...where, createdAt: instantBounds(range.previous) } }) : null,
  ]);
  const count = (status: ProjectStatus) => grouped.find((row) => row.status === status)?._count._all ?? 0;

  const base: ProjectAnalytics = {
    scope: access.projects,
    total: grouped.reduce((sum, row) => sum + row._count._all, 0),
    byStatus: PROJECT_STATUSES.map((status) => ({ status, label: projectStatusLabels[status], count: count(status) })),
    active: count("ACTIVE"),
    completed: count("COMPLETED"),
    overdue,
    created: flow(created, createdBefore),
    createdSeries: null,
    progressBands: null,
    byLead: null,
    progress: null,
  };
  if (!options.detail) return base;

  const ids = await scopedProjectIds(context);
  const [series, bands, leads, attention] = await Promise.all([
    projectsCreatedSeries(context, range, ids),
    // Progress per project, banded, in one statement: no project row leaves the database.
    db().$queryRaw<{ band: ProgressBand; n: number }[]>`
      SELECT band, count(*)::int AS n FROM (
        SELECT CASE
                 WHEN count(t.id) = 0 THEN 'none'
                 WHEN count(t.id) FILTER (WHERE t.status = 'DONE') = 0 THEN '0'
                 WHEN count(t.id) FILTER (WHERE t.status = 'DONE') = count(t.id) THEN '100'
                 WHEN count(t.id) FILTER (WHERE t.status = 'DONE') * 2 < count(t.id) THEN '1-49'
                 ELSE '50-99'
               END AS band
          FROM projects p
          LEFT JOIN tasks t ON t.organization_id = p.organization_id AND t.project_id = p.id AND t.status <> 'CANCELLED'
         WHERE p.organization_id = ${context.organization.id}::uuid
           AND p.archived_at IS NULL
           AND (${ids === null}::boolean OR p.id = ANY(${ids ?? []}::uuid[]))
         GROUP BY p.id
      ) per_project GROUP BY band`,
    access.workload === "team"
      ? db().project.groupBy({ by: ["leadMemberId"], where, _count: { _all: true }, orderBy: [{ _count: { leadMemberId: "desc" } }, { leadMemberId: "asc" }], take: LEAD_ROWS })
      : null,
    db().project.findMany({
      where: { ...where, status: { not: "COMPLETED" } },
      select: { id: true, name: true, status: true, dueDate: true },
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }, { id: "asc" }],
      take: PROGRESS_ROWS,
    }),
  ]);

  const leadNames = leads
    ? await db().organizationMember.findMany({
        where: { organizationId: context.organization.id, id: { in: leads.map((row) => row.leadMemberId) } },
        select: { id: true, user: { select: { name: true } } },
      })
    : [];

  return {
    ...base,
    createdSeries: toSeries(range, { created: series }),
    progressBands: PROGRESS_BANDS.map((band) => ({ band, label: progressBandLabels[band], count: bands.find((row) => row.band === band)?.n ?? 0 })),
    // Most projects first; leads with the same number in name order, so the list never reshuffles between requests.
    byLead: leads
      ? leads
          .map((row) => ({
            memberId: row.leadMemberId,
            name: leadNames.find((member) => member.id === row.leadMemberId)?.user.name ?? "Unknown",
            count: row._count._all,
          }))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || a.memberId.localeCompare(b.memberId))
      : null,
    progress: await progressFor(context, attention, range.today),
  };
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export interface WorkloadRow {
  /** Null for tasks nobody is assigned to. */
  memberId: string | null;
  name: string;
  isSelf: boolean;
  open: number;
  overdue: number;
}

export interface TaskAnalytics {
  scope: "all" | "own";
  /** Every task in scope, cancelled ones included. */
  total: number;
  byStatus: { status: TaskStatus; label: string; count: number }[];
  open: number;
  done: number;
  cancelled: number;
  overdue: number;
  /** Open tasks by priority. */
  byPriority: { priority: TaskPriority; label: string; count: number }[];
  /** Tasks created in the period (by creation time). */
  created: Flow;
  /** Tasks now done whose completion time is in the period. */
  completed: Flow;
  /** DONE / (all − CANCELLED), one decimal. Null when there is nothing to measure. */
  completionRate: string | null;
  /** overdue / open, one decimal. Null when nothing is open. */
  overdueRate: string | null;
  series: Series | null;
  /** Open work per assignee, most first. Only the viewer's own row without `analytics:view_team`. */
  workload: WorkloadRow[] | null;
  workloadScope: "team" | "self";
}

const WORKLOAD_ROWS = 12;

export async function getTaskAnalytics(context: TenantContext, range: ReportRange, options: { detail?: boolean } = {}): Promise<TaskAnalytics> {
  assertTenantContext(context);
  const access = analyticsAccess(context.role);
  const where = taskScope(context);
  const open = { in: [...OPEN_TASK_STATUSES] };
  const today = startOfDay(range.today);
  const completedIn = (period: { from: string | null; to: string }) => ({ ...where, status: "DONE" as const, completedAt: instantBounds(period) });

  const [byStatus, byPriority, overdue, created, createdBefore, completed, completedBefore] = await Promise.all([
    db().task.groupBy({ by: ["status"], where, _count: { _all: true } }),
    db().task.groupBy({ by: ["priority"], where: { ...where, status: open }, _count: { _all: true } }),
    db().task.count({ where: { ...where, status: open, dueDate: { lt: today } } }),
    db().task.count({ where: { ...where, createdAt: instantBounds(range) } }),
    range.previous ? db().task.count({ where: { ...where, createdAt: instantBounds(range.previous) } }) : null,
    db().task.count({ where: completedIn(range) }),
    range.previous ? db().task.count({ where: completedIn(range.previous) }) : null,
  ]);

  const count = (status: TaskStatus) => byStatus.find((row) => row.status === status)?._count._all ?? 0;
  const total = byStatus.reduce((sum, row) => sum + row._count._all, 0);
  const openCount = OPEN_TASK_STATUSES.reduce((sum, status) => sum + count(status), 0);
  const done = count("DONE");
  const cancelled = count("CANCELLED");

  const base: TaskAnalytics = {
    scope: access.projects,
    total,
    byStatus: TASK_STATUSES.map((status) => ({ status, label: taskStatusLabels[status], count: count(status) })),
    open: openCount,
    done,
    cancelled,
    overdue,
    byPriority: TASK_PRIORITIES.map((priority) => ({
      priority,
      label: taskPriorityLabels[priority],
      count: byPriority.find((row) => row.priority === priority)?._count._all ?? 0,
    })),
    created: flow(created, createdBefore),
    completed: flow(completed, completedBefore),
    completionRate: rate(done, total - cancelled),
    overdueRate: rate(overdue, openCount),
    series: null,
    workload: null,
    workloadScope: access.workload,
  };
  if (!options.detail) return base;

  const ids = await scopedProjectIds(context);
  const selfId = context.membership.id;
  // Without the team permission the breakdown is the viewer's own row and nothing else.
  const assignee = access.workload === "team" ? {} : { assigneeMemberId: selfId };
  const [createdSeries, completedSeries, openBy, overdueBy] = await Promise.all([
    tasksCreatedSeries(context, range, ids),
    tasksCompletedSeries(context, range, ids),
    db().task.groupBy({
      by: ["assigneeMemberId"],
      where: { ...where, ...assignee, status: open },
      _count: { _all: true },
      orderBy: [{ _count: { assigneeMemberId: "desc" } }, { assigneeMemberId: "asc" }],
      take: WORKLOAD_ROWS,
    }),
    db().task.groupBy({ by: ["assigneeMemberId"], where: { ...where, ...assignee, status: open, dueDate: { lt: today } }, _count: { _all: true } }),
  ]);
  // Unassigned tasks have no assignee to group on by count: add them explicitly for the team view.
  const unassigned = access.workload === "team" ? await db().task.count({ where: { ...where, status: open, assigneeMemberId: null } }) : 0;

  const memberIds = openBy.map((row) => row.assigneeMemberId).filter((id): id is string => id !== null);
  const names = memberIds.length
    ? await db().organizationMember.findMany({
        where: { organizationId: context.organization.id, id: { in: memberIds } },
        select: { id: true, user: { select: { name: true } } },
      })
    : [];
  const overdueOf = (memberId: string | null) => overdueBy.find((row) => row.assigneeMemberId === memberId)?._count._all ?? 0;

  const workload: WorkloadRow[] = openBy
    .filter((row) => row.assigneeMemberId !== null)
    .map((row) => ({
      memberId: row.assigneeMemberId,
      name: names.find((member) => member.id === row.assigneeMemberId)?.user.name ?? "Unknown",
      isSelf: row.assigneeMemberId === selfId,
      open: row._count._all,
      overdue: overdueOf(row.assigneeMemberId),
    }));
  if (unassigned > 0) workload.push({ memberId: null, name: "Unassigned", isSelf: false, open: unassigned, overdue: overdueOf(null) });
  workload.sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));

  return { ...base, series: toSeries(range, { created: createdSeries, completed: completedSeries }), workload };
}

// ---------------------------------------------------------------------------
// The task report: the list behind the task figures, and its export
// ---------------------------------------------------------------------------

export const TASK_REPORT_PAGE_SIZE = 25;
export const TASK_PERIOD_BASES = ["created", "completed"] as const;
export type TaskPeriodBasis = (typeof TASK_PERIOD_BASES)[number];
export const TASK_STATES = ["open", "overdue"] as const;
export type TaskState = (typeof TASK_STATES)[number];

export interface TaskReportFilter {
  status?: TaskStatus;
  priority?: TaskPriority;
  /** "open": any open status. "overdue": open and past its due date. */
  state?: TaskState;
  /** Limit to the range, by this date. Without it the range is not applied. */
  basis?: TaskPeriodBasis;
  /** A member id, "me" or "unassigned". Someone else's id is honoured only with `analytics:view_team`. */
  assignee?: string;
  page?: number;
}

export interface TaskReportItem {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeName: string | null;
  dueDate: string | null;
  overdue: boolean;
  createdOn: string;
  completedOn: string | null;
}

export interface TaskReportPage {
  items: TaskReportItem[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
}

/** The one place the report's filters become a query. The list and the export both use it. */
function taskReportWhere(context: TenantContext, filter: TaskReportFilter, range: ReportRange) {
  const access = analyticsAccess(context.role);
  const today = startOfDay(range.today);
  const open = { in: [...OPEN_TASK_STATUSES] };

  let assignee: { assigneeMemberId?: string | null } = {};
  if (filter.assignee === "me") assignee = { assigneeMemberId: context.membership.id };
  else if (filter.assignee === "unassigned") assignee = { assigneeMemberId: null };
  else if (isUuid(filter.assignee)) {
    // Asking for someone else's tasks is a team breakdown. Without the permission the request narrows to the viewer.
    assignee = { assigneeMemberId: access.workload === "team" ? filter.assignee : context.membership.id };
  }

  const state = filter.state === "overdue" ? { status: open, dueDate: { lt: today } } : filter.state === "open" ? { status: open } : {};
  // An explicit status and a state can both be given; a combination that cannot match returns nothing, which is true.
  const status = filter.status && TASK_STATUSES.includes(filter.status) ? { status: filter.status } : {};
  const period =
    filter.basis === "created"
      ? { createdAt: instantBounds(range) }
      : filter.basis === "completed"
        ? { status: "DONE" as const, completedAt: instantBounds(range) }
        : {};

  return {
    AND: [
      taskScope(context),
      assignee,
      state,
      status,
      period,
      filter.priority && TASK_PRIORITIES.includes(filter.priority) ? { priority: filter.priority } : {},
    ],
  };
}

const reportSelect = {
  id: true,
  projectId: true,
  title: true,
  status: true,
  priority: true,
  dueDate: true,
  createdAt: true,
  completedAt: true,
  project: { select: { name: true } },
  assignee: { select: { member: { select: { user: { select: { name: true } } } } } },
} as const;

type ReportRow = {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: Date | null;
  createdAt: Date;
  completedAt: Date | null;
  project: { name: string };
  assignee: { member: { user: { name: string } } } | null;
};

function toReportItem(row: ReportRow, today: string): TaskReportItem {
  const dueDate = row.dueDate ? formatDate(row.dueDate) : null;
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.project.name,
    title: row.title,
    status: row.status,
    priority: row.priority,
    assigneeName: row.assignee?.member.user.name ?? null,
    dueDate,
    overdue: OPEN_TASK_STATUSES.includes(row.status) && dueDate !== null && dueDate < today,
    createdOn: formatDate(row.createdAt),
    completedOn: row.completedAt ? formatDate(row.completedAt) : null,
  };
}

const reportOrder = [{ createdAt: "desc" as const }, { id: "desc" as const }];

export async function listTaskReport(context: TenantContext, filter: TaskReportFilter, range: ReportRange): Promise<TaskReportPage> {
  assertTenantContext(context);
  const where = taskReportWhere(context, filter, range);
  const total = await db().task.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / TASK_REPORT_PAGE_SIZE));
  const wanted = typeof filter.page === "number" && Number.isInteger(filter.page) && filter.page > 0 ? filter.page : 1;
  const page = Math.min(wanted, pageCount);
  const rows = await db().task.findMany({
    where,
    select: reportSelect,
    orderBy: reportOrder,
    skip: (page - 1) * TASK_REPORT_PAGE_SIZE,
    take: TASK_REPORT_PAGE_SIZE,
  });
  return { items: rows.map((row) => toReportItem(row, range.today)), total, page, pageCount, pageSize: TASK_REPORT_PAGE_SIZE };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

/** An export never has more rows than this. A larger report is narrowed with its filters. */
export const EXPORT_MAX_ROWS = 10_000;
const EXPORT_BATCH = 500;

export const TASK_EXPORT_COLUMNS = ["Task", "Project", "Status", "Priority", "Assignee", "Due date", "Overdue", "Created (UTC)", "Completed (UTC)"] as const;

/**
 * The task report as CSV, a batch at a time: at most EXPORT_BATCH rows are in
 * memory at once, and at most EXPORT_MAX_ROWS are written. Same scope, same
 * filters and same order as the list on screen. No ids are exported.
 */
export async function* exportTaskReport(context: TenantContext, filter: TaskReportFilter, range: ReportRange): AsyncGenerator<string> {
  assertTenantContext(context);
  const where = taskReportWhere(context, filter, range);
  yield csvRow([...TASK_EXPORT_COLUMNS]);

  let cursor: string | undefined;
  for (let written = 0; written < EXPORT_MAX_ROWS; ) {
    const rows: ReportRow[] = await db().task.findMany({
      where,
      select: reportSelect,
      orderBy: reportOrder,
      take: Math.min(EXPORT_BATCH, EXPORT_MAX_ROWS - written),
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) return;
    let chunk = "";
    for (const row of rows) {
      const item = toReportItem(row, range.today);
      chunk += csvRow([
        item.title,
        item.projectName,
        trusted(taskStatusLabels[item.status]),
        trusted(taskPriorityLabels[item.priority]),
        item.assigneeName,
        item.dueDate ? trusted(item.dueDate) : null,
        trusted(item.overdue ? "Yes" : "No"),
        trusted(item.createdOn),
        item.completedOn ? trusted(item.completedOn) : null,
      ]);
    }
    yield chunk;
    written += rows.length;
    if (rows.length < EXPORT_BATCH) return;
    cursor = rows[rows.length - 1]?.id;
  }
}

export const PROJECT_EXPORT_COLUMNS = ["Project", "Status", "Lead", "Start date", "Due date", "Overdue", "Tasks (not cancelled)", "Tasks done", "Progress %"] as const;

/** Every project in scope with its progress, as CSV, a batch at a time. */
export async function* exportProjects(context: TenantContext, range: ReportRange): AsyncGenerator<string> {
  assertTenantContext(context);
  const where = projectScope(context);
  yield csvRow([...PROJECT_EXPORT_COLUMNS]);

  let cursor: string | undefined;
  for (let written = 0; written < EXPORT_MAX_ROWS; ) {
    const rows = await db().project.findMany({
      where,
      select: { id: true, name: true, status: true, startDate: true, dueDate: true, lead: { select: { user: { select: { name: true } } } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: Math.min(200, EXPORT_MAX_ROWS - written),
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) return;
    const progress = await progressFor(context, rows, range.today);
    let chunk = "";
    rows.forEach((row, index) => {
      const figures = progress[index];
      chunk += csvRow([
        row.name,
        trusted(projectStatusLabels[row.status]),
        row.lead.user.name,
        trusted(formatDate(row.startDate)),
        row.dueDate ? trusted(formatDate(row.dueDate)) : null,
        trusted(figures?.overdue ? "Yes" : "No"),
        figures?.tasks ?? 0,
        figures?.done ?? 0,
        figures?.percent ? trusted(figures.percent) : null,
      ]);
    });
    yield chunk;
    written += rows.length;
    if (rows.length < 200) return;
    cursor = rows[rows.length - 1]?.id;
  }
}
