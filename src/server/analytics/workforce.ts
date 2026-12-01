import "server-only";

import { db } from "@/server/db/client";
import { forbidden } from "@/server/errors";
import { ROLES, roleLabels, type Role } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { analyticsAccess } from "./access";
import { compare } from "./compare";
import { csvRow } from "./csv";
import { bucketLabel, bucketsBetween, bucketUnit, instantBounds, type ReportRange } from "./range";
import type { Flow, Series } from "./work";

/**
 * Workforce analytics: how many people, in which departments and roles.
 *
 * For owners, admins and managers (`analytics:view_team`); anyone else is
 * refused here, not merely shown nothing.
 *
 * What is counted follows what the viewer may see in the employee directory:
 * - Headcounts, departments and roles count ACTIVE members only. Everyone
 *   with this section may see those.
 * - The suspended count, and who joined or was removed in the period, need
 *   `members:view_inactive` (owners and admins), because a manager cannot see
 *   suspended or removed members individually either. For a manager those
 *   fields are null, which the page renders as "not available", never as 0.
 *
 * Only counts and department names leave this module: no names, addresses or
 * other details of any person.
 *
 * Dates. "Joined" uses the membership's join time; "removed" uses its removal
 * time and counts members who are still removed. A suspension has no
 * timestamp of its own, so suspensions are reported as a current count only.
 */

export interface WorkforceAnalytics {
  active: number;
  /** Null when the viewer may not see inactive members. */
  suspended: number | null;
  /** Departments that are not archived. */
  departments: number;
  byRole: { role: Role; label: string; count: number }[];
  /** Active members per department, largest first; people without one are the last row. */
  byDepartment: { departmentId: string | null; name: string; count: number }[];
  /** How many departments were folded into the final "Other departments" row, if any. */
  departmentsFolded: number;
  /** Null when the viewer may not see inactive members. */
  joined: Flow | null;
  removed: Flow | null;
  joinedSeries: Series | null;
}

/** Departments shown individually in the chart; the rest are folded into one row. The export lists all of them. */
const DEPARTMENT_ROWS = 12;

async function headcounts(context: TenantContext) {
  const organizationId = context.organization.id;
  const [grouped, departments] = await Promise.all([
    db().organizationMember.groupBy({ by: ["departmentId"], where: { organizationId, status: "ACTIVE" }, _count: { _all: true } }),
    db().department.findMany({ where: { organizationId, archivedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 1000 }),
  ]);
  const count = (departmentId: string | null) => grouped.find((row) => row.departmentId === departmentId)?._count._all ?? 0;
  const rows = departments
    .map((department) => ({ departmentId: department.id as string | null, name: department.name, count: count(department.id) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { rows, unassigned: count(null), departments: departments.length };
}

export async function getWorkforceAnalytics(context: TenantContext, range: ReportRange, options: { detail?: boolean } = {}): Promise<WorkforceAnalytics> {
  assertTenantContext(context);
  const access = analyticsAccess(context.role);
  if (!access.workforce) throw forbidden("insufficient_role");
  const organizationId = context.organization.id;
  const inactive = access.membershipChanges;

  const joinedIn = (period: { from: string | null; to: string }) =>
    db().organizationMember.count({ where: { organizationId, joinedAt: instantBounds(period) } });
  const removedIn = (period: { from: string | null; to: string }) =>
    db().organizationMember.count({ where: { organizationId, status: "REMOVED", removedAt: instantBounds(period) } });

  const [byRole, suspended, head, joined, joinedBefore, removed, removedBefore] = await Promise.all([
    db().organizationMember.groupBy({ by: ["role"], where: { organizationId, status: "ACTIVE" }, _count: { _all: true } }),
    inactive ? db().organizationMember.count({ where: { organizationId, status: "SUSPENDED" } }) : null,
    headcounts(context),
    inactive ? joinedIn(range) : null,
    inactive && range.previous ? joinedIn(range.previous) : null,
    inactive ? removedIn(range) : null,
    inactive && range.previous ? removedIn(range.previous) : null,
  ]);

  const shown = head.rows.slice(0, DEPARTMENT_ROWS);
  const folded = head.rows.slice(DEPARTMENT_ROWS);
  const byDepartment = [...shown];
  if (folded.length > 0) byDepartment.push({ departmentId: null, name: "Other departments", count: folded.reduce((sum, row) => sum + row.count, 0) });
  if (head.unassigned > 0) byDepartment.push({ departmentId: null, name: "No department", count: head.unassigned });

  let joinedSeries: Series | null = null;
  if (options.detail && inactive) {
    const unit = bucketUnit(range);
    const { gte, lt } = instantBounds(range);
    const rows = await db().$queryRaw<{ bucket: string; n: number }[]>`
      SELECT to_char(date_trunc(${unit}, m.joined_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, count(*)::int AS n
        FROM organization_members m
       WHERE m.organization_id = ${organizationId}::uuid
         AND (${gte ?? null}::timestamptz IS NULL OR m.joined_at >= ${gte ?? null}::timestamptz)
         AND m.joined_at < ${lt}::timestamptz
       GROUP BY 1 ORDER BY 1`;
    const from = range.from ?? rows[0]?.bucket ?? range.to;
    joinedSeries = {
      unit,
      points: bucketsBetween(from, range.to, unit).map((bucket) => ({
        bucket,
        label: bucketLabel(bucket, unit),
        values: { joined: rows.find((row) => row.bucket === bucket)?.n ?? 0 },
      })),
    };
  }

  const asFlow = (current: number | null, previous: number | null): Flow | null =>
    current === null ? null : { current, previous: range.previous ? previous : null, comparison: compare(current, range.previous ? (previous ?? 0) : null) };

  return {
    active: byRole.reduce((sum, row) => sum + row._count._all, 0),
    suspended,
    departments: head.departments,
    byRole: ROLES.map((role) => ({ role, label: roleLabels[role], count: byRole.find((row) => row.role === role)?._count._all ?? 0 })),
    byDepartment,
    departmentsFolded: folded.length,
    joined: asFlow(joined, joinedBefore),
    removed: asFlow(removed, removedBefore),
    joinedSeries,
  };
}

export const WORKFORCE_EXPORT_COLUMNS = ["Department", "Active members"] as const;

/** Active headcount per department, every department listed. Counts only: no person appears in it. */
export async function* exportWorkforce(context: TenantContext): AsyncGenerator<string> {
  assertTenantContext(context);
  if (!analyticsAccess(context.role).workforce) throw forbidden("insufficient_role");
  const head = await headcounts(context);
  let chunk = csvRow([...WORKFORCE_EXPORT_COLUMNS]);
  for (const row of head.rows) chunk += csvRow([row.name, row.count]);
  chunk += csvRow(["(No department)", head.unassigned]);
  yield chunk;
}
