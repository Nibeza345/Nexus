import "server-only";

import { recordActivity } from "@/server/audit/activity";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { conflict, forbidden, invalid, notFound } from "@/server/errors";
import { withOrganizationLock, type Tx } from "@/server/organizations/transaction";
import { isUuid } from "@/server/projects/access";
import { can } from "@/server/rbac/permissions";
import type { MemberStatus, Role } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { DEPARTMENT_DESCRIPTION_MAX, normalizeDepartmentName } from "./names";

/**
 * Departments.
 *
 * Same shape as every other tenant service: each function takes a verified
 * TenantContext, the organization id comes from it and from nowhere else,
 * and every id from a request (department, member) is looked up together
 * with that organization id, so an id from another organization matches
 * nothing.
 *
 * Everyone in the organization may see its departments. Creating, editing,
 * archiving, deleting and choosing a manager is for owners and admins,
 * judged on the actor's role as stored at the moment of the change.
 *
 * A department's manager is information about the organization's structure.
 * Being one grants nothing: no permission anywhere depends on it.
 */

export interface DepartmentInput {
  name: string;
  description: string | null;
  /** Null or empty means "no manager". */
  managerMemberId: string | null;
}

export interface DepartmentListItem {
  id: string;
  name: string;
  description: string | null;
  archived: boolean;
  manager: { memberId: string; name: string } | null;
  /** Active members assigned to the department. */
  headcount: number;
}

export interface DepartmentMemberItem {
  memberId: string;
  name: string;
  email: string;
  role: Role;
  status: MemberStatus;
  jobTitle: string | null;
  isManager: boolean;
}

export interface DepartmentDetail extends DepartmentListItem {
  createdAt: Date;
  updatedAt: Date;
  /** Everyone assigned, whatever their status (needed to empty a department). */
  assignedCount: number;
  members: DepartmentMemberItem[];
  /** True when more members exist than `members` holds. */
  membersTruncated: boolean;
  canManage: boolean;
}

export interface DepartmentOption {
  id: string;
  name: string;
}

export interface ManagerOption {
  memberId: string;
  name: string;
  role: Role;
}

const MEMBER_LIST_LIMIT = 200;

function requireManage(role: Role): void {
  if (!can(role, "departments:manage")) throw forbidden("insufficient_role");
}

function normalise(input: DepartmentInput) {
  const name = normalizeDepartmentName(input.name);
  if (name === null) throw invalid("invalid_input");
  let description: string | null = null;
  if (input.description !== null && input.description !== undefined) {
    if (typeof input.description !== "string") throw invalid("invalid_input");
    const text = input.description.trim();
    if (text.length > DEPARTMENT_DESCRIPTION_MAX || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
      throw invalid("invalid_input");
    }
    description = text.length === 0 ? null : text;
  }
  return { name, description };
}

/** A department of this organization, or not-found. */
async function loadDepartment(tx: Tx, organizationId: string, departmentId: unknown) {
  if (!isUuid(departmentId)) throw notFound("department_not_found");
  const department = await tx.department.findUnique({
    where: { organizationId_id: { organizationId, id: departmentId } },
    select: { id: true, name: true, description: true, managerMemberId: true, archivedAt: true },
  });
  if (!department) throw notFound("department_not_found");
  return department;
}

/**
 * Validates a manager: a member of this organization, and active. Looked up
 * inside the organization, so a member id from elsewhere is not found.
 * Any role may be a department manager; it changes nothing about the role.
 */
async function loadManager(tx: Tx, organizationId: string, memberId: string | null): Promise<string | null> {
  if (memberId === null || memberId === "") return null;
  if (!isUuid(memberId)) throw notFound("member_not_found");
  const member = await tx.organizationMember.findUnique({
    where: { organizationId_id: { organizationId, id: memberId } },
    select: { id: true, status: true },
  });
  if (!member) throw notFound("member_not_found");
  if (member.status !== "ACTIVE") throw conflict("member_not_active");
  return member.id;
}

/** Whether another department of the organization already has this name, ignoring case. */
async function nameTaken(tx: Tx, organizationId: string, name: string, exceptId?: string): Promise<boolean> {
  const existing = await tx.department.findFirst({
    where: {
      organizationId,
      name: { equals: name, mode: "insensitive" },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { id: true },
  });
  return existing !== null;
}

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";

export async function createDepartment(context: TenantContext, input: DepartmentInput): Promise<{ id: string }> {
  const data = normalise(input);
  const organizationId = context.organization.id;

  try {
    return await withOrganizationLock(context, async (tx, actor) => {
      requireManage(actor.role);
      if (await nameTaken(tx, organizationId, data.name)) throw conflict("department_name_taken");
      const managerMemberId = await loadManager(tx, organizationId, input.managerMemberId);

      const department = await tx.department.create({
        data: { ...data, organizationId, managerMemberId },
        select: { id: true },
      });
      const audit = { organizationId, actorMemberId: actor.memberId, entityType: "department", entityId: department.id } as const;
      await recordActivity(tx, { ...audit, action: "department.created", metadata: { name: data.name } });
      if (managerMemberId) {
        await recordActivity(tx, {
          ...audit,
          action: "department.manager_changed",
          metadata: { fromMemberId: null, toMemberId: managerMemberId, reason: "assigned" },
        });
      }
      return department;
    });
  } catch (error) {
    // The unique index is the backstop for the check above.
    if (isUniqueViolation(error)) throw conflict("department_name_taken");
    throw error;
  }
}

/** Edits a department's name, description and manager. Not while it is archived. */
export async function updateDepartment(context: TenantContext, departmentId: string, input: DepartmentInput): Promise<void> {
  const data = normalise(input);
  const organizationId = context.organization.id;

  try {
    await withOrganizationLock(context, async (tx, actor) => {
      requireManage(actor.role);
      const department = await loadDepartment(tx, organizationId, departmentId);
      if (department.archivedAt !== null) throw conflict("department_archived");
      if (data.name.toLowerCase() !== department.name.toLowerCase() && (await nameTaken(tx, organizationId, data.name, department.id))) {
        throw conflict("department_name_taken");
      }

      const managerChanges = (input.managerMemberId || null) !== department.managerMemberId;
      // Validated only when it changes, like a task's assignee.
      const managerMemberId = managerChanges
        ? await loadManager(tx, organizationId, input.managerMemberId)
        : department.managerMemberId;

      const changed = [data.name !== department.name && "name", data.description !== department.description && "description"].filter(
        (field): field is "name" | "description" => field !== false,
      );
      if (changed.length === 0 && !managerChanges) return;

      await tx.department.update({
        where: { organizationId_id: { organizationId, id: department.id } },
        data: { ...data, managerMemberId },
      });
      const audit = { organizationId, actorMemberId: actor.memberId, entityType: "department", entityId: department.id } as const;
      if (changed.length > 0) await recordActivity(tx, { ...audit, action: "department.updated", metadata: { fields: changed } });
      if (managerChanges) {
        await recordActivity(tx, {
          ...audit,
          action: "department.manager_changed",
          metadata: { fromMemberId: department.managerMemberId, toMemberId: managerMemberId, reason: "assigned" },
        });
      }
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict("department_name_taken");
    throw error;
  }
}

/**
 * Archives or restores a department.
 *
 * Archiving never moves people: everyone assigned (whatever their status)
 * must be reassigned first, or it is refused. The manager designation is
 * cleared as part of archiving, in the same transaction, and recorded: an
 * archived department has no manager. Restoring brings back the department
 * as it was, without a manager and without members.
 */
export async function setDepartmentArchived(context: TenantContext, departmentId: string, archived: boolean): Promise<void> {
  const organizationId = context.organization.id;

  await withOrganizationLock(context, async (tx, actor) => {
    requireManage(actor.role);
    const department = await loadDepartment(tx, organizationId, departmentId);
    if ((department.archivedAt !== null) === archived) throw conflict("no_change");

    const audit = { organizationId, actorMemberId: actor.memberId, entityType: "department", entityId: department.id } as const;
    if (archived) {
      const assigned = await tx.organizationMember.count({ where: { organizationId, departmentId: department.id } });
      if (assigned > 0) throw conflict("department_not_empty");

      await tx.department.update({
        where: { organizationId_id: { organizationId, id: department.id } },
        data: { archivedAt: new Date(), managerMemberId: null },
      });
      if (department.managerMemberId !== null) {
        await recordActivity(tx, {
          ...audit,
          action: "department.manager_changed",
          metadata: { fromMemberId: department.managerMemberId, toMemberId: null, reason: "department_archived" },
        });
      }
      await recordActivity(tx, { ...audit, action: "department.archived", metadata: {} });
    } else {
      await tx.department.update({
        where: { organizationId_id: { organizationId, id: department.id } },
        data: { archivedAt: null },
      });
      await recordActivity(tx, { ...audit, action: "department.restored", metadata: {} });
    }
  });
}

/**
 * Deletes a department that nobody is assigned to. The row goes; the audit
 * trail keeps every entry about it, and the deletion records its name.
 * A department with anyone assigned must be emptied (or archived) instead.
 */
export async function deleteDepartment(context: TenantContext, departmentId: string): Promise<void> {
  const organizationId = context.organization.id;

  await withOrganizationLock(context, async (tx, actor) => {
    requireManage(actor.role);
    const department = await loadDepartment(tx, organizationId, departmentId);
    const assigned = await tx.organizationMember.count({ where: { organizationId, departmentId: department.id } });
    if (assigned > 0) throw conflict("department_not_empty");

    await tx.department.delete({ where: { organizationId_id: { organizationId, id: department.id } } });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "department.deleted",
      entityType: "department",
      entityId: department.id,
      metadata: { name: department.name },
    });
  });
}

/** Active headcount per department, in one grouped query. */
async function headcounts(organizationId: string, departmentIds: string[]): Promise<Map<string, number>> {
  if (departmentIds.length === 0) return new Map();
  const groups = await db().organizationMember.groupBy({
    by: ["departmentId"],
    where: { organizationId, status: "ACTIVE", departmentId: { in: departmentIds } },
    _count: { _all: true },
  });
  return new Map(groups.map((group) => [group.departmentId as string, group._count._all]));
}

export async function listDepartments(
  context: TenantContext,
  filter: { archived?: boolean; search?: string } = {},
): Promise<DepartmentListItem[]> {
  assertTenantContext(context);
  if (!can(context.role, "departments:view")) throw forbidden("insufficient_role");
  const organizationId = context.organization.id;
  const search = searchTerm(filter.search);

  const departments = await db().department.findMany({
    where: {
      organizationId,
      archivedAt: filter.archived ? { not: null } : null,
      ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
    },
    select: {
      id: true,
      name: true,
      description: true,
      archivedAt: true,
      manager: { select: { id: true, user: { select: { name: true } } } },
    },
    orderBy: { name: "asc" },
    take: 200,
  });
  const counts = await headcounts(organizationId, departments.map((department) => department.id));

  return departments.map((department) => ({
    id: department.id,
    name: department.name,
    description: department.description,
    archived: department.archivedAt !== null,
    manager: department.manager ? { memberId: department.manager.id, name: department.manager.user.name } : null,
    headcount: counts.get(department.id) ?? 0,
  }));
}

export async function getDepartment(context: TenantContext, departmentId: string): Promise<DepartmentDetail> {
  assertTenantContext(context);
  if (!can(context.role, "departments:view")) throw forbidden("insufficient_role");
  const organizationId = context.organization.id;
  if (!isUuid(departmentId)) throw notFound("department_not_found");
  // Suspended members are shown only to those who manage membership.
  const statuses: MemberStatus[] = can(context.role, "members:view_inactive") ? ["ACTIVE", "SUSPENDED"] : ["ACTIVE"];

  const department = await db().department.findUnique({
    where: { organizationId_id: { organizationId, id: departmentId } },
    select: {
      id: true,
      name: true,
      description: true,
      archivedAt: true,
      createdAt: true,
      updatedAt: true,
      managerMemberId: true,
      manager: { select: { id: true, user: { select: { name: true } } } },
      members: {
        where: { status: { in: statuses } },
        select: { id: true, role: true, status: true, jobTitle: true, user: { select: { name: true, email: true } } },
        orderBy: [{ status: "asc" }, { user: { name: "asc" } }],
        take: MEMBER_LIST_LIMIT + 1,
      },
    },
  });
  if (!department) throw notFound("department_not_found");

  const [active, assigned] = await Promise.all([
    db().organizationMember.count({ where: { organizationId, departmentId: department.id, status: "ACTIVE" } }),
    db().organizationMember.count({ where: { organizationId, departmentId: department.id } }),
  ]);

  return {
    id: department.id,
    name: department.name,
    description: department.description,
    archived: department.archivedAt !== null,
    manager: department.manager ? { memberId: department.manager.id, name: department.manager.user.name } : null,
    headcount: active,
    assignedCount: assigned,
    createdAt: department.createdAt,
    updatedAt: department.updatedAt,
    members: department.members.slice(0, MEMBER_LIST_LIMIT).map((member) => ({
      memberId: member.id,
      name: member.user.name,
      email: member.user.email,
      role: member.role,
      status: member.status,
      jobTitle: member.jobTitle,
      isManager: member.id === department.managerMemberId,
    })),
    membersTruncated: department.members.length > MEMBER_LIST_LIMIT,
    canManage: can(context.role, "departments:manage"),
  };
}

/** Departments people can be assigned to: the ones that are not archived. */
export async function listDepartmentOptions(context: TenantContext): Promise<DepartmentOption[]> {
  assertTenantContext(context);
  if (!can(context.role, "departments:view")) throw forbidden("insufficient_role");
  return db().department.findMany({
    where: { organizationId: context.organization.id, archivedAt: null },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
    take: 200,
  });
}

/** Active members who can be named manager of a department. For owners and admins. */
export async function listManagerCandidates(context: TenantContext): Promise<ManagerOption[]> {
  assertTenantContext(context);
  requireManage(context.role);
  const members = await db().organizationMember.findMany({
    where: { organizationId: context.organization.id, status: "ACTIVE" },
    select: { id: true, role: true, user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
    take: 500,
  });
  return members.map((member) => ({ memberId: member.id, name: member.user.name, role: member.role }));
}

/** Whether a department with this id exists in the caller's organization. For the proxy gate. */
export async function departmentExists(context: TenantContext, departmentId: unknown): Promise<boolean> {
  assertTenantContext(context);
  if (!isUuid(departmentId)) return false;
  const department = await db().department.findUnique({
    where: { organizationId_id: { organizationId: context.organization.id, id: departmentId } },
    select: { id: true },
  });
  return department !== null;
}
