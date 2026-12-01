import "server-only";

import { recordActivity } from "@/server/audit/activity";
import { memberName, notify } from "@/server/notifications/notify";
import { quoted } from "@/server/notifications/types";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { conflict, forbidden, invalid, notFound } from "@/server/errors";
import { withOrganizationLock, type Tx } from "@/server/organizations/transaction";
import {
  canChooseProjectLead,
  canCreateProject,
  canLeadProject,
  OPEN_TASK_STATUSES,
  PROJECT_STATUSES,
  projectStatusLabels,
  type ProjectAccess,
  type ProjectStatus,
} from "@/server/rbac/projects";
import type { MemberStatus, Role } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import {
  DESCRIPTION_MAX,
  formatDate,
  isUuid,
  loadProject,
  optionalText,
  parseDate,
  PROJECT_NAME_MAX,
  requiredText,
  requireProjectAccess,
  viewerOf,
  visibleProjects,
  type Viewer,
} from "./access";

/**
 * Projects.
 *
 * Same shape as every other tenant service: each function takes a verified
 * TenantContext; the organization id comes from it and from nowhere else.
 * Writes run under the organization lock with the actor re-read, so the role
 * that authorizes a change is the one stored at that moment. Every id that
 * arrives from a request (project, member) is looked up together with the
 * context's organization id, so an id from another organization matches
 * nothing.
 *
 * Projects are never deleted. Archiving is the end of a project's life: it
 * becomes read-only and drops out of the default lists, with all its tasks
 * and history intact, and an owner or admin can restore it.
 */

export interface ProjectInput {
  name: string;
  description: string | null;
  status: ProjectStatus;
  /** YYYY-MM-DD */
  startDate: string;
  dueDate: string | null;
  leadMemberId: string;
}

export interface ProjectListItem {
  id: string;
  name: string;
  status: ProjectStatus;
  startDate: string;
  dueDate: string | null;
  archived: boolean;
  leadName: string;
  memberCount: number;
  taskCount: number;
  openTaskCount: number;
}

export interface ProjectMemberItem {
  memberId: string;
  name: string;
  email: string;
  role: Role;
  status: MemberStatus;
  isLead: boolean;
}

export interface ProjectDetail {
  id: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  startDate: string;
  dueDate: string | null;
  archived: boolean;
  createdAt: Date;
  updatedAt: Date;
  lead: { memberId: string; name: string };
  members: ProjectMemberItem[];
  /** What the viewer may do, for deciding which controls to render. */
  access: ProjectAccess;
}

export interface MemberOption {
  memberId: string;
  name: string;
  role: Role;
}

export interface ProjectFilter {
  status?: ProjectStatus;
  /** Default false: archived projects are listed only when asked for. */
  archived?: boolean;
  search?: string;
}

const viewerFrom = (context: TenantContext): Viewer => ({ memberId: context.membership.id, role: context.role });

function normalise(input: ProjectInput) {
  if (!PROJECT_STATUSES.includes(input.status)) throw invalid("invalid_input");
  const startDate = parseDate(input.startDate);
  const dueDate = input.dueDate === null || input.dueDate === "" ? null : parseDate(input.dueDate);
  if (dueDate && dueDate < startDate) throw invalid("invalid_input");
  return {
    name: requiredText(input.name, PROJECT_NAME_MAX),
    description: optionalText(input.description, DESCRIPTION_MAX),
    status: input.status,
    startDate,
    dueDate,
  };
}

/**
 * A member of this organization who can be put in charge of a project:
 * active, and a manager or above. Looked up inside the organization, so a
 * member id from elsewhere is simply not found.
 */
async function loadLead(tx: Tx, organizationId: string, memberId: unknown): Promise<string> {
  if (!isUuid(memberId)) throw notFound("member_not_found");
  const member = await tx.organizationMember.findUnique({
    where: { organizationId_id: { organizationId, id: memberId } },
    select: { id: true, role: true, status: true },
  });
  if (!member) throw notFound("member_not_found");
  if (member.status !== "ACTIVE") throw conflict("member_not_active");
  if (!canLeadProject(member.role)) throw conflict("lead_not_eligible");
  return member.id;
}

/** The lead is always on the project: this adds them if they are not. */
async function ensureProjectMember(
  tx: Tx,
  organizationId: string,
  projectId: string,
  memberId: string,
  addedByMemberId: string,
): Promise<void> {
  await tx.projectMember.upsert({
    where: { organizationId_projectId_memberId: { organizationId, projectId, memberId } },
    create: { organizationId, projectId, memberId, addedByMemberId },
    update: {},
  });
}

export async function createProject(context: TenantContext, input: ProjectInput): Promise<{ id: string }> {
  const data = normalise(input);

  return withOrganizationLock(context, async (tx, actor) => {
    if (!canCreateProject(actor.role)) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;

    // A manager creates projects they lead. Putting someone else in charge
    // is for owners and admins.
    if (input.leadMemberId !== actor.memberId && !canChooseProjectLead(actor.role)) {
      throw forbidden("insufficient_role");
    }
    const leadMemberId = await loadLead(tx, organizationId, input.leadMemberId);

    const project = await tx.project.create({
      data: { ...data, organizationId, leadMemberId, createdByMemberId: actor.memberId },
      select: { id: true },
    });
    await ensureProjectMember(tx, organizationId, project.id, leadMemberId, actor.memberId);
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "project.created",
      entityType: "project",
      entityId: project.id,
      metadata: { status: data.status, leadMemberId },
    });
    return project;
  });
}

export async function updateProject(context: TenantContext, projectId: string, input: ProjectInput): Promise<void> {
  const data = normalise(input);

  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const project = await loadProject(tx, organizationId, viewerOf(actor), projectId);
    requireProjectAccess(project, "edit");

    const current = await tx.project.findUniqueOrThrow({
      where: { organizationId_id: { organizationId, id: project.id } },
      select: { name: true, description: true, status: true, startDate: true, dueDate: true },
    });
    const same = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
    const changed = [
      data.name !== current.name && "name",
      data.description !== current.description && "description",
      data.status !== current.status && "status",
      !same(data.startDate, current.startDate) && "startDate",
      !same(data.dueDate, current.dueDate) && "dueDate",
    ].filter((field): field is "name" | "description" | "status" | "startDate" | "dueDate" => field !== false);

    const leadChanges = input.leadMemberId !== project.leadMemberId;
    let leadMemberId = project.leadMemberId;
    if (leadChanges) {
      requireProjectAccess(project, "changeLead");
      leadMemberId = await loadLead(tx, organizationId, input.leadMemberId);
    }
    if (changed.length === 0 && !leadChanges) return;

    await tx.project.update({
      where: { organizationId_id: { organizationId, id: project.id } },
      data: { ...data, leadMemberId },
    });
    const audit = { organizationId, actorMemberId: actor.memberId, entityType: "project", entityId: project.id } as const;
    if (changed.length > 0) {
      // Which fields changed, not their values.
      await recordActivity(tx, { ...audit, action: "project.updated", metadata: { fields: changed } });
    }
    if (changed.includes("status")) {
      // Everyone on the project, except whoever changed it.
      const members = await tx.projectMember.findMany({ where: { organizationId, projectId: project.id }, select: { memberId: true } });
      await notify(tx, {
        organizationId,
        actorMemberId: actor.memberId,
        type: "PROJECT_STATUS_CHANGED",
        entityId: project.id,
        recipients: members.map((member) => member.memberId),
        title: `${quoted(data.name)} is now ${projectStatusLabels[data.status].toLowerCase()}`,
        body: `${await memberName(tx, organizationId, actor.memberId)} changed the project from ${projectStatusLabels[current.status].toLowerCase()} to ${projectStatusLabels[data.status].toLowerCase()}.`,
      });
    }
    if (leadChanges) {
      await ensureProjectMember(tx, organizationId, project.id, leadMemberId, actor.memberId);
      await recordActivity(tx, {
        ...audit,
        action: "project.lead_changed",
        metadata: { fromMemberId: project.leadMemberId, toMemberId: leadMemberId },
      });
    }
  });
}

/** Archives or restores a project. Nothing is deleted either way. */
export async function setProjectArchived(context: TenantContext, projectId: string, archived: boolean): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const project = await loadProject(tx, organizationId, viewerOf(actor), projectId);
    if (project.relation.archived === archived) {
      // Still a matter of role first: a manager is not told the state.
      if (!(actor.role === "OWNER" || actor.role === "ADMIN")) throw forbidden("insufficient_role");
      throw conflict("no_change");
    }
    requireProjectAccess(project, archived ? "archive" : "restore");

    await tx.project.update({
      where: { organizationId_id: { organizationId, id: project.id } },
      data: { archivedAt: archived ? new Date() : null },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: archived ? "project.archived" : "project.restored",
      entityType: "project",
      entityId: project.id,
      metadata: {},
    });
  });
}

export async function addProjectMember(context: TenantContext, projectId: string, memberId: string): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const project = await loadProject(tx, organizationId, viewerOf(actor), projectId);
    requireProjectAccess(project, "manageMembers");

    // The member must belong to this organization, and be active in it.
    if (!isUuid(memberId)) throw notFound("member_not_found");
    const member = await tx.organizationMember.findUnique({
      where: { organizationId_id: { organizationId, id: memberId } },
      select: { id: true, status: true },
    });
    if (!member) throw notFound("member_not_found");
    if (member.status !== "ACTIVE") throw conflict("member_not_active");

    const existing = await tx.projectMember.findUnique({
      where: { organizationId_projectId_memberId: { organizationId, projectId: project.id, memberId: member.id } },
      select: { id: true },
    });
    if (existing) throw conflict("already_project_member");

    await tx.projectMember.create({
      data: { organizationId, projectId: project.id, memberId: member.id, addedByMemberId: actor.memberId },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "project.member_added",
      entityType: "project",
      entityId: project.id,
      metadata: { memberId: member.id },
    });
    await notify(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      type: "PROJECT_MEMBER_ADDED",
      entityId: project.id,
      recipients: [member.id],
      title: `You were added to ${quoted(project.name)}`,
      body: `${await memberName(tx, organizationId, actor.memberId)} added you to the project.`,
    });
  });
}

/**
 * Takes a member off a project. Their tasks in it are not deleted and not
 * left pointing at someone who is no longer there: they become unassigned,
 * in the same transaction, and the number is recorded.
 */
export async function removeProjectMember(context: TenantContext, projectId: string, memberId: string): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const project = await loadProject(tx, organizationId, viewerOf(actor), projectId);
    requireProjectAccess(project, "manageMembers");

    if (!isUuid(memberId)) throw notFound("member_not_found");
    const membership = await tx.projectMember.findUnique({
      where: { organizationId_projectId_memberId: { organizationId, projectId: project.id, memberId } },
      select: { id: true },
    });
    if (!membership) throw notFound("member_not_found");
    // A project always has its lead on it. Choose another lead first.
    if (memberId === project.leadMemberId) throw conflict("project_lead_required");

    const unassigned = await tx.task.updateMany({
      where: { organizationId, projectId: project.id, assigneeMemberId: memberId },
      data: { assigneeMemberId: null },
    });
    await tx.projectMember.delete({ where: { id: membership.id } });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "project.member_removed",
      entityType: "project",
      entityId: project.id,
      metadata: { memberId, tasksUnassigned: unassigned.count },
    });
  });
}

/** Projects the viewer may see, newest first. */
export async function listProjects(context: TenantContext, filter: ProjectFilter = {}): Promise<ProjectListItem[]> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const search = searchTerm(filter.search);

  const projects = await db().project.findMany({
    where: {
      ...visibleProjects(organizationId, viewerFrom(context)),
      archivedAt: filter.archived ? { not: null } : null,
      ...(filter.status ? { status: filter.status } : {}),
      ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
    },
    select: {
      id: true,
      name: true,
      status: true,
      startDate: true,
      dueDate: true,
      archivedAt: true,
      lead: { select: { user: { select: { name: true } } } },
      _count: { select: { members: true, tasks: true } },
    },
    orderBy: [{ createdAt: "desc" }],
    take: 200,
  });
  if (projects.length === 0) return [];

  // Open tasks per project, in one grouped query scoped to the organization.
  const open = await db().task.groupBy({
    by: ["projectId"],
    where: { organizationId, projectId: { in: projects.map((project) => project.id) }, status: { in: [...OPEN_TASK_STATUSES] } },
    _count: { _all: true },
  });
  const openByProject = new Map(open.map((group) => [group.projectId, group._count._all]));

  return projects.map((project) => ({
    id: project.id,
    name: project.name,
    status: project.status,
    startDate: formatDate(project.startDate),
    dueDate: project.dueDate ? formatDate(project.dueDate) : null,
    archived: project.archivedAt !== null,
    leadName: project.lead.user.name,
    memberCount: project._count.members,
    taskCount: project._count.tasks,
    openTaskCount: openByProject.get(project.id) ?? 0,
  }));
}

export async function getProject(context: TenantContext, projectId: string): Promise<ProjectDetail> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const loaded = await loadProject(db(), organizationId, viewerFrom(context), projectId);

  const project = await db().project.findUniqueOrThrow({
    where: { organizationId_id: { organizationId, id: loaded.id } },
    select: {
      id: true,
      name: true,
      description: true,
      status: true,
      startDate: true,
      dueDate: true,
      archivedAt: true,
      createdAt: true,
      updatedAt: true,
      leadMemberId: true,
      lead: { select: { user: { select: { name: true } } } },
      members: {
        select: { member: { select: { id: true, role: true, status: true, user: { select: { name: true, email: true } } } } },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  return {
    id: project.id,
    name: project.name,
    description: project.description,
    status: project.status,
    startDate: formatDate(project.startDate),
    dueDate: project.dueDate ? formatDate(project.dueDate) : null,
    archived: project.archivedAt !== null,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    lead: { memberId: project.leadMemberId, name: project.lead.user.name },
    members: project.members.map(({ member }) => ({
      memberId: member.id,
      name: member.user.name,
      email: member.user.email,
      role: member.role,
      status: member.status,
      isLead: member.id === project.leadMemberId,
    })),
    access: loaded.access,
  };
}

const optionOf = (member: { id: string; role: Role; user: { name: string } }): MemberOption => ({
  memberId: member.id,
  name: member.user.name,
  role: member.role,
});

/** Active members who could lead a project. For whoever may create one. */
export async function listLeadCandidates(context: TenantContext): Promise<MemberOption[]> {
  assertTenantContext(context);
  if (!canCreateProject(context.role)) throw forbidden("insufficient_role");

  const members = await db().organizationMember.findMany({
    where: { organizationId: context.organization.id, status: "ACTIVE", role: { in: ["OWNER", "ADMIN", "MANAGER"] } },
    select: { id: true, role: true, user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  // A manager may only name themselves.
  const options = members.map(optionOf);
  return canChooseProjectLead(context.role)
    ? options
    : options.filter((option) => option.memberId === context.membership.id);
}

/** Active members of the organization who are not on the project yet. */
export async function listProjectCandidates(context: TenantContext, projectId: string): Promise<MemberOption[]> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const project = await loadProject(db(), organizationId, viewerFrom(context), projectId);
  requireProjectAccess(project, "manageMembers");

  const members = await db().organizationMember.findMany({
    where: { organizationId, status: "ACTIVE", projectMemberships: { none: { projectId: project.id } } },
    select: { id: true, role: true, user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return members.map(optionOf);
}
