import "server-only";

import { normalizeJobTitle } from "@/server/departments/names";
import { recordActivity } from "@/server/audit/activity";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { conflict, forbidden, invalid, notFound } from "@/server/errors";
import { withOrganizationLock } from "@/server/organizations/transaction";
import { isUuid } from "@/server/projects/access";
import { can } from "@/server/rbac/permissions";
import { MEMBER_STATUSES, ROLES, type MemberStatus, type Role } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

/**
 * The employee directory.
 *
 * An "employee" is an organization membership: the same row the membership
 * services manage. This module reads it as a directory and edits its work
 * profile (job title, department). It deliberately does nothing else:
 * roles, suspension, reactivation, removal and invitations stay with the
 * membership services, so there is one implementation of each.
 *
 * The work profile belongs to the membership, not to the user. Someone in
 * two organizations has two independent profiles, and neither organization
 * can see or change the other's.
 *
 * What is returned is a fixed set of fields: name, email, role, status, job
 * title, department, date joined. Nothing from the authentication tables.
 */

export const EMPLOYEE_PAGE_SIZE = 25;

export const EMPLOYEE_SORTS = ["name", "joined"] as const;
export type EmployeeSort = (typeof EMPLOYEE_SORTS)[number];
export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export interface EmployeeFilter {
  search?: string;
  /** A department id, or "none" for people without a department. */
  department?: string;
  role?: Role;
  /** Honoured only for viewers who may see inactive members. */
  status?: MemberStatus;
  sort?: EmployeeSort;
  direction?: SortDirection;
  /** 1-based. */
  page?: number;
}

export interface EmployeeItem {
  memberId: string;
  name: string;
  email: string;
  role: Role;
  status: MemberStatus;
  jobTitle: string | null;
  department: { id: string; name: string; archived: boolean } | null;
  joinedAt: Date;
  isSelf: boolean;
}

export interface EmployeePage {
  items: EmployeeItem[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  /** Whether the viewer sees suspended and removed members (and may filter by status). */
  includesInactive: boolean;
}

export interface EmployeeDetail extends EmployeeItem {
  /** Departments this person is the manager of. */
  manages: { id: string; name: string }[];
  canEditProfile: boolean;
}

const select = {
  id: true,
  role: true,
  status: true,
  jobTitle: true,
  joinedAt: true,
  user: { select: { name: true, email: true } },
  department: { select: { id: true, name: true, archivedAt: true } },
} as const;

type Row = {
  id: string;
  role: Role;
  status: MemberStatus;
  jobTitle: string | null;
  joinedAt: Date;
  user: { name: string; email: string };
  department: { id: string; name: string; archivedAt: Date | null } | null;
};

const toItem = (row: Row, viewerMemberId: string): EmployeeItem => ({
  memberId: row.id,
  name: row.user.name,
  email: row.user.email,
  role: row.role,
  status: row.status,
  jobTitle: row.jobTitle,
  department: row.department
    ? { id: row.department.id, name: row.department.name, archived: row.department.archivedAt !== null }
    : null,
  joinedAt: row.joinedAt,
  isSelf: row.id === viewerMemberId,
});

/** Which statuses the viewer may see at all. */
const visibleStatuses = (role: Role): MemberStatus[] =>
  can(role, "members:view_inactive") ? [...MEMBER_STATUSES] : ["ACTIVE"];

/**
 * One page of the directory.
 *
 * Filters that are not recognised values are ignored rather than passed on.
 * The search term is bounded and used only through Prisma's parameterised
 * `contains`. The page is clamped to the pages that exist.
 */
export async function listEmployees(context: TenantContext, filter: EmployeeFilter = {}): Promise<EmployeePage> {
  assertTenantContext(context);
  if (!can(context.role, "employees:view")) throw forbidden("insufficient_role");
  const organizationId = context.organization.id;
  const allowed = visibleStatuses(context.role);
  const includesInactive = allowed.length > 1;

  const search = searchTerm(filter.search);
  const status = filter.status && allowed.includes(filter.status) ? filter.status : undefined;
  const role = filter.role && ROLES.includes(filter.role) ? filter.role : undefined;
  const department =
    filter.department === "none" ? { departmentId: null } : isUuid(filter.department) ? { departmentId: filter.department } : {};

  const where = {
    // The organization comes from the verified context, and only from there.
    organizationId,
    // Without a status filter, the default view is people who are in the
    // organization now: removed members appear only when asked for.
    status: status ?? { in: includesInactive ? (["ACTIVE", "SUSPENDED"] as MemberStatus[]) : allowed },
    ...(role ? { role } : {}),
    ...department,
    ...(search
      ? {
          OR: [
            { user: { name: { contains: search, mode: "insensitive" as const } } },
            { user: { email: { contains: search, mode: "insensitive" as const } } },
          ],
        }
      : {}),
  };

  const direction: SortDirection = filter.direction === "desc" ? "desc" : "asc";
  const orderBy =
    filter.sort === "joined"
      ? [{ joinedAt: direction }, { id: "asc" as const }]
      : [{ user: { name: direction } }, { id: "asc" as const }];

  const total = await db().organizationMember.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / EMPLOYEE_PAGE_SIZE));
  const requested = Number.isInteger(filter.page) && (filter.page as number) > 0 ? (filter.page as number) : 1;
  const page = Math.min(requested, pageCount);

  const rows = await db().organizationMember.findMany({
    where,
    select,
    orderBy,
    skip: (page - 1) * EMPLOYEE_PAGE_SIZE,
    take: EMPLOYEE_PAGE_SIZE,
  });

  return {
    items: rows.map((row) => toItem(row, context.membership.id)),
    total,
    page,
    pageSize: EMPLOYEE_PAGE_SIZE,
    pageCount,
    includesInactive,
  };
}

/**
 * One employee of the caller's organization. Not found covers: no such
 * member, a member of another organization, and a member the viewer may not
 * see (suspended or removed, for those who do not manage membership).
 */
export async function getEmployee(context: TenantContext, memberId: string): Promise<EmployeeDetail> {
  assertTenantContext(context);
  if (!can(context.role, "employees:view")) throw forbidden("insufficient_role");
  const organizationId = context.organization.id;
  if (!isUuid(memberId)) throw notFound("member_not_found");

  const row = await db().organizationMember.findFirst({
    where: { organizationId, id: memberId, status: { in: visibleStatuses(context.role) } },
    select: { ...select, departmentsManaged: { select: { id: true, name: true }, orderBy: { name: "asc" } } },
  });
  if (!row) throw notFound("member_not_found");

  return {
    ...toItem(row, context.membership.id),
    manages: row.departmentsManaged,
    canEditProfile: can(context.role, "employees:edit_profile") && row.status !== "REMOVED",
  };
}

/** Whether `memberId` names an employee the caller may see. For the proxy gate. */
export async function employeeVisible(context: TenantContext, memberId: unknown): Promise<boolean> {
  assertTenantContext(context);
  if (!isUuid(memberId)) return false;
  const row = await db().organizationMember.findFirst({
    where: { organizationId: context.organization.id, id: memberId, status: { in: visibleStatuses(context.role) } },
    select: { id: true },
  });
  return row !== null;
}

export interface EmployeeProfileInput {
  jobTitle: string | null;
  /** Null or empty means "no department". */
  departmentId: string | null;
}

/**
 * Edits a member's work profile: job title and department. Nothing else.
 *
 * Owners and admins only, judged on the actor's role as stored now. The role
 * of the person being edited does not matter, because nothing here confers
 * anything: an admin may record the owner's job title. The input type has no
 * role or status field, so neither can be changed through this function.
 *
 * The department must belong to this organization (looked up with the
 * context's organization id) and must not be archived.
 */
export async function updateEmployeeProfile(
  context: TenantContext,
  memberId: string,
  input: EmployeeProfileInput,
): Promise<void> {
  const jobTitle = normalizeJobTitle(input.jobTitle);
  if (jobTitle === undefined) throw invalid("invalid_input");
  const organizationId = context.organization.id;

  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "employees:edit_profile")) throw forbidden("insufficient_role");

    if (!isUuid(memberId)) throw notFound("member_not_found");
    const member = await tx.organizationMember.findUnique({
      where: { organizationId_id: { organizationId, id: memberId } },
      select: { id: true, status: true, jobTitle: true, departmentId: true },
    });
    if (!member) throw notFound("member_not_found");
    // Someone who has been removed has no work profile to edit.
    if (member.status === "REMOVED") throw conflict("member_already_removed");

    let departmentId: string | null = null;
    if (input.departmentId !== null && input.departmentId !== "") {
      if (!isUuid(input.departmentId)) throw notFound("department_not_found");
      const department = await tx.department.findUnique({
        where: { organizationId_id: { organizationId, id: input.departmentId } },
        select: { id: true, archivedAt: true },
      });
      if (!department) throw notFound("department_not_found");
      // Staying in a department is always allowed; moving into an archived one is not.
      if (department.archivedAt !== null && department.id !== member.departmentId) throw conflict("department_archived");
      departmentId = department.id;
    }

    const titleChanges = jobTitle !== member.jobTitle;
    const departmentChanges = departmentId !== member.departmentId;
    if (!titleChanges && !departmentChanges) return;

    await tx.organizationMember.update({
      where: { organizationId_id: { organizationId, id: member.id } },
      data: { jobTitle, departmentId },
    });
    const audit = { organizationId, actorMemberId: actor.memberId, entityType: "member", entityId: member.id } as const;
    if (titleChanges) {
      // That it changed, not what it says.
      await recordActivity(tx, { ...audit, action: "employee.profile_updated", metadata: { fields: ["jobTitle"] } });
    }
    if (departmentChanges) {
      await recordActivity(tx, {
        ...audit,
        action: "employee.department_changed",
        metadata: { fromDepartmentId: member.departmentId, toDepartmentId: departmentId, reason: "assigned" },
      });
    }
  });
}
