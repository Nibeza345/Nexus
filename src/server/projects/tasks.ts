import "server-only";

import { recordActivity } from "@/server/audit/activity";
import { memberName, notify } from "@/server/notifications/notify";
import { quoted } from "@/server/notifications/types";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { conflict, forbidden, invalid, notFound } from "@/server/errors";
import { withOrganizationLock, type Tx } from "@/server/organizations/transaction";
import {
  canChangeTaskStatus,
  OPEN_TASK_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskPriority,
  type TaskStatus,
  taskStatusLabels,
} from "@/server/rbac/projects";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import {
  DESCRIPTION_MAX,
  formatDate,
  isUuid,
  loadProject,
  optionalText,
  parseDate,
  requiredText,
  requireProjectAccess,
  TASK_TITLE_MAX,
  viewerOf,
  visibleProjects,
  type Viewer,
} from "./access";

/**
 * Tasks. A task belongs to one project, and through it to one organization.
 *
 * Every operation goes through the project first (`loadProject`), which
 * settles both tenancy and visibility: a task is reachable only by naming a
 * project of the caller's organization that the caller may see, and the task
 * is then looked up inside that project. A task id from another project or
 * another organization matches nothing.
 *
 * An assignee must be on the task's project. The database holds this too:
 * the assignee is a foreign key into the project's own member list.
 *
 * Tasks are never deleted. A task that should not be done is cancelled.
 */

export interface TaskInput {
  title: string;
  description: string | null;
  priority: TaskPriority;
  /** YYYY-MM-DD */
  dueDate: string | null;
  assigneeMemberId: string | null;
}

export interface TaskItem {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  assignee: { memberId: string; name: string } | null;
  createdByName: string;
  createdAt: Date;
  updatedAt: Date;
  /** Whether the viewer is the assignee. */
  mine: boolean;
}

export interface TaskFilter {
  status?: TaskStatus;
  priority?: TaskPriority;
  /** A member id, "me", or "unassigned". */
  assignee?: string;
  search?: string;
}

const viewerFrom = (context: TenantContext): Viewer => ({ memberId: context.membership.id, role: context.role });

function normalise(input: TaskInput) {
  if (!TASK_PRIORITIES.includes(input.priority)) throw invalid("invalid_input");
  return {
    title: requiredText(input.title, TASK_TITLE_MAX),
    description: optionalText(input.description, DESCRIPTION_MAX),
    priority: input.priority,
    dueDate: input.dueDate === null || input.dueDate === "" ? null : parseDate(input.dueDate),
  };
}

/**
 * Validates an assignee: on this project, in this organization, and active.
 * Returns the member id, or null for "unassigned".
 */
async function loadAssignee(
  tx: Tx,
  organizationId: string,
  projectId: string,
  memberId: string | null,
): Promise<string | null> {
  if (memberId === null || memberId === "") return null;
  if (!isUuid(memberId)) throw conflict("assignee_not_on_project");

  const membership = await tx.projectMember.findUnique({
    where: { organizationId_projectId_memberId: { organizationId, projectId, memberId } },
    select: { member: { select: { id: true, status: true } } },
  });
  // Not on the project, in another organization, or nonexistent: one answer.
  if (!membership) throw conflict("assignee_not_on_project");
  if (membership.member.status !== "ACTIVE") throw conflict("member_not_active");
  return membership.member.id;
}

/** A task of a given project, or not-found. */
async function loadTask(tx: Tx, organizationId: string, projectId: string, taskId: unknown) {
  if (!isUuid(taskId)) throw notFound("task_not_found");
  const task = await tx.task.findUnique({
    where: { organizationId_id: { organizationId, id: taskId } },
    select: {
      id: true,
      projectId: true,
      title: true,
      description: true,
      status: true,
      priority: true,
      dueDate: true,
      assigneeMemberId: true,
    },
  });
  // In this organization but another project: also not found here.
  if (!task || task.projectId !== projectId) throw notFound("task_not_found");
  return task;
}

const completion = (status: TaskStatus, now: Date) => (status === "DONE" ? now : null);

export async function createTask(context: TenantContext, projectId: string, input: TaskInput): Promise<{ id: string }> {
  const data = normalise(input);

  return withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const project = await loadProject(tx, organizationId, viewerOf(actor), projectId);
    requireProjectAccess(project, "manageTasks");
    const assigneeMemberId = await loadAssignee(tx, organizationId, project.id, input.assigneeMemberId);

    const task = await tx.task.create({
      data: { ...data, organizationId, projectId: project.id, assigneeMemberId, createdByMemberId: actor.memberId },
      select: { id: true },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "task.created",
      entityType: "task",
      entityId: task.id,
      metadata: { projectId: project.id, priority: data.priority, assigneeMemberId },
    });
    await notify(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      type: "TASK_ASSIGNED",
      entityId: task.id,
      recipients: [assigneeMemberId],
      title: `You were assigned ${quoted(data.title)}`,
      body: `${await memberName(tx, organizationId, actor.memberId)} assigned you this task in ${quoted(project.name)}.`,
      metadata: { projectId: project.id },
    });
    return task;
  });
}

/** Edits a task's content, assignee and status. For whoever manages the project's tasks. */
export async function updateTask(
  context: TenantContext,
  projectId: string,
  taskId: string,
  input: TaskInput & { status: TaskStatus },
): Promise<void> {
  const data = normalise(input);
  if (!TASK_STATUSES.includes(input.status)) throw invalid("invalid_input");

  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const project = await loadProject(tx, organizationId, viewerOf(actor), projectId);
    requireProjectAccess(project, "manageTasks");
    const task = await loadTask(tx, organizationId, project.id, taskId);

    const assigneeChanges = (input.assigneeMemberId || null) !== task.assigneeMemberId;
    // The assignee is validated only when it changes: a task may stay with
    // someone who has since been suspended until a manager moves it.
    const assigneeMemberId = assigneeChanges
      ? await loadAssignee(tx, organizationId, project.id, input.assigneeMemberId)
      : task.assigneeMemberId;

    const changed = [
      data.title !== task.title && "title",
      data.description !== task.description && "description",
      data.priority !== task.priority && "priority",
      (data.dueDate?.getTime() ?? null) !== (task.dueDate?.getTime() ?? null) && "dueDate",
    ].filter((field): field is "title" | "description" | "priority" | "dueDate" => field !== false);
    const statusChanges = input.status !== task.status;
    if (changed.length === 0 && !assigneeChanges && !statusChanges) return;

    const now = new Date();
    await tx.task.update({
      where: { organizationId_id: { organizationId, id: task.id } },
      data: {
        ...data,
        assigneeMemberId,
        status: input.status,
        ...(statusChanges ? { completedAt: completion(input.status, now) } : {}),
      },
    });

    const audit = { organizationId, actorMemberId: actor.memberId, entityType: "task", entityId: task.id } as const;
    if (changed.length > 0) await recordActivity(tx, { ...audit, action: "task.updated", metadata: { fields: changed } });
    if (assigneeChanges) {
      await recordActivity(tx, { ...audit, action: "task.assigned", metadata: { assigneeMemberId } });
    }
    if (statusChanges) {
      await recordActivity(tx, { ...audit, action: "task.status_changed", metadata: { from: task.status, to: input.status } });
    }
    if (assigneeChanges || statusChanges) {
      const actorName = await memberName(tx, organizationId, actor.memberId);
      const target = { organizationId, actorMemberId: actor.memberId, entityId: task.id, metadata: { projectId: project.id } };
      if (assigneeChanges) {
        // The new assignee learns of the task as it now is, its status included: one message, not two.
        await notify(tx, {
          ...target,
          type: "TASK_ASSIGNED",
          recipients: [assigneeMemberId],
          title: `You were assigned ${quoted(data.title)}`,
          body: `${actorName} assigned you this task in ${quoted(project.name)}.`,
        });
      } else {
        await notify(tx, {
          ...target,
          type: "TASK_STATUS_CHANGED",
          recipients: [assigneeMemberId],
          title: `${quoted(data.title)} is now ${taskStatusLabels[input.status].toLowerCase()}`,
          body: `${actorName} moved your task from ${taskStatusLabels[task.status].toLowerCase()} to ${taskStatusLabels[input.status].toLowerCase()} in ${quoted(project.name)}.`,
        });
      }
    }
  });
}

/**
 * Moves a task to another status. Besides those who manage tasks, the
 * assignee may do this for their own task (see `canChangeTaskStatus`).
 */
export async function setTaskStatus(
  context: TenantContext,
  projectId: string,
  taskId: string,
  status: TaskStatus,
): Promise<void> {
  if (!TASK_STATUSES.includes(status)) throw invalid("invalid_input");

  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const project = await loadProject(tx, organizationId, viewerOf(actor), projectId);
    const task = await loadTask(tx, organizationId, project.id, taskId);

    const allowed = canChangeTaskStatus({
      relation: project.relation,
      isAssignee: task.assigneeMemberId === actor.memberId,
      from: task.status,
      to: status,
    });
    if (!allowed) {
      if (project.relation.archived) throw conflict("project_archived");
      throw forbidden("insufficient_role");
    }
    if (status === task.status) throw conflict("no_change");

    await tx.task.update({
      where: { organizationId_id: { organizationId, id: task.id } },
      data: { status, completedAt: completion(status, new Date()) },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "task.status_changed",
      entityType: "task",
      entityId: task.id,
      metadata: { from: task.status, to: status },
    });
    // The assignee is told when someone else moves their task. Moving one's own task tells nobody.
    await notify(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      type: "TASK_STATUS_CHANGED",
      entityId: task.id,
      recipients: [task.assigneeMemberId],
      title: `${quoted(task.title)} is now ${taskStatusLabels[status].toLowerCase()}`,
      body: `${await memberName(tx, organizationId, actor.memberId)} moved your task from ${taskStatusLabels[task.status].toLowerCase()} to ${taskStatusLabels[status].toLowerCase()} in ${quoted(project.name)}.`,
      metadata: { projectId: project.id },
    });
  });
}

const taskSelect = {
  id: true,
  projectId: true,
  title: true,
  description: true,
  status: true,
  priority: true,
  dueDate: true,
  createdAt: true,
  updatedAt: true,
  assigneeMemberId: true,
  project: { select: { name: true } },
  assignee: { select: { member: { select: { id: true, user: { select: { name: true } } } } } },
  createdBy: { select: { user: { select: { name: true } } } },
} as const;

type TaskRow = {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  assigneeMemberId: string | null;
  project: { name: string };
  assignee: { member: { id: string; user: { name: string } } } | null;
  createdBy: { user: { name: string } };
};

const toItem = (task: TaskRow, viewer: Viewer): TaskItem => ({
  id: task.id,
  projectId: task.projectId,
  projectName: task.project.name,
  title: task.title,
  description: task.description,
  status: task.status,
  priority: task.priority,
  dueDate: task.dueDate ? formatDate(task.dueDate) : null,
  assignee: task.assignee ? { memberId: task.assignee.member.id, name: task.assignee.member.user.name } : null,
  createdByName: task.createdBy.user.name,
  createdAt: task.createdAt,
  updatedAt: task.updatedAt,
  mine: task.assigneeMemberId === viewer.memberId,
});

function filterWhere(filter: TaskFilter, viewer: Viewer) {
  const search = searchTerm(filter.search);
  let assignee: { assigneeMemberId: string | null } | Record<string, never> = {};
  if (filter.assignee === "unassigned") assignee = { assigneeMemberId: null };
  else if (filter.assignee === "me") assignee = { assigneeMemberId: viewer.memberId };
  else if (isUuid(filter.assignee)) assignee = { assigneeMemberId: filter.assignee };

  return {
    ...(filter.status && TASK_STATUSES.includes(filter.status) ? { status: filter.status } : {}),
    ...(filter.priority && TASK_PRIORITIES.includes(filter.priority) ? { priority: filter.priority } : {}),
    ...assignee,
    ...(search ? { title: { contains: search, mode: "insensitive" as const } } : {}),
  };
}

/** The tasks of one project, for anyone who may see the project. */
export async function listTasks(context: TenantContext, projectId: string, filter: TaskFilter = {}): Promise<TaskItem[]> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const viewer = viewerFrom(context);
  const project = await loadProject(db(), organizationId, viewer, projectId);

  const tasks = await db().task.findMany({
    where: { organizationId, projectId: project.id, ...filterWhere(filter, viewer) },
    select: taskSelect,
    orderBy: [{ status: "asc" }, { priority: "desc" }, { createdAt: "desc" }],
    take: 500,
  });
  return tasks.map((task) => toItem(task, viewer));
}

export async function getTask(context: TenantContext, projectId: string, taskId: string): Promise<TaskItem> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const viewer = viewerFrom(context);
  const project = await loadProject(db(), organizationId, viewer, projectId);
  if (!isUuid(taskId)) throw notFound("task_not_found");

  const task = await db().task.findFirst({
    where: { organizationId, projectId: project.id, id: taskId },
    select: taskSelect,
  });
  if (!task) throw notFound("task_not_found");
  return toItem(task, viewer);
}

/**
 * Tasks assigned to the viewer, across the projects they can still see.
 * Archived projects are left out: nothing can be done with their tasks.
 */
export async function listMyTasks(
  context: TenantContext,
  filter: { includeClosed?: boolean; search?: string } = {},
): Promise<TaskItem[]> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const viewer = viewerFrom(context);
  const search = searchTerm(filter.search);

  const tasks = await db().task.findMany({
    where: {
      organizationId,
      assigneeMemberId: viewer.memberId,
      project: { ...visibleProjects(organizationId, viewer), archivedAt: null },
      ...(filter.includeClosed ? {} : { status: { in: [...OPEN_TASK_STATUSES] } }),
      ...(search ? { title: { contains: search, mode: "insensitive" as const } } : {}),
    },
    select: taskSelect,
    orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { priority: "desc" }, { createdAt: "desc" }],
    take: 500,
  });
  return tasks.map((task) => toItem(task, viewer));
}

/** Project members a task can be assigned to: on the project and active. */
export async function listAssignees(
  context: TenantContext,
  projectId: string,
): Promise<{ memberId: string; name: string }[]> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const project = await loadProject(db(), organizationId, viewerFrom(context), projectId);

  const members = await db().projectMember.findMany({
    where: { organizationId, projectId: project.id, member: { status: "ACTIVE" } },
    select: { member: { select: { id: true, user: { select: { name: true } } } } },
    orderBy: { member: { user: { name: "asc" } } },
  });
  return members.map(({ member }) => ({ memberId: member.id, name: member.user.name }));
}
