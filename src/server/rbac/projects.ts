import type { Role } from "./roles";

/**
 * Who may do what with projects and tasks.
 *
 * Pure, like roles.ts: the services load current state inside a locked
 * transaction and ask these functions. Access depends on two things only:
 * the actor's organization role, and their relation to the project (its
 * lead, a member of it, or neither). Both are read from the database at the
 * moment of the decision; neither is ever taken from the request.
 *
 * The matrix
 * ----------
 *                                   OWNER  ADMIN  MANAGER             EMPLOYEE
 *  See a project and its tasks      all    all    lead or member      member
 *  Create a project                 yes    yes    yes, as its lead    no
 *  Edit details and status          yes    yes    if lead             no
 *  Change the lead                  yes    yes    no                  no
 *  Add and remove project members   yes    yes    if lead             no
 *  Archive and restore              yes    yes    no                  no
 *  Create, edit, assign, cancel     yes    yes    if lead or member   no
 *    tasks
 *  Change a task's status           yes    yes    if lead or member   own assigned tasks,
 *                                                                     not to "cancelled"
 *
 * Consistency with the rest of the model: owners and admins administer
 * everything in the organization, as they do members and invitations;
 * managers act only inside projects they belong to; employees act only on
 * work assigned to them. An archived project is read-only for everyone until
 * an owner or admin restores it.
 */

export const PROJECT_STATUSES = ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const TASK_STATUSES = ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "CANCELLED"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const projectStatusLabels: Record<ProjectStatus, string> = {
  PLANNED: "Planned",
  ACTIVE: "Active",
  ON_HOLD: "On hold",
  COMPLETED: "Completed",
};

export const taskStatusLabels: Record<TaskStatus, string> = {
  TODO: "To do",
  IN_PROGRESS: "In progress",
  IN_REVIEW: "In review",
  DONE: "Done",
  CANCELLED: "Cancelled",
};

export const taskPriorityLabels: Record<TaskPriority, string> = {
  LOW: "Low",
  MEDIUM: "Medium",
  HIGH: "High",
  URGENT: "Urgent",
};

/** Statuses in which a task still needs someone's attention. */
export const OPEN_TASK_STATUSES: readonly TaskStatus[] = ["TODO", "IN_PROGRESS", "IN_REVIEW"];
export const isOpenTask = (status: TaskStatus): boolean => OPEN_TASK_STATUSES.includes(status);

const administers = (role: Role): boolean => role === "OWNER" || role === "ADMIN";

/** Roles that see every project of the organization without being on it. */
export const seesAllProjects = administers;

/** Roles that may create a project. A manager can only create one they lead. */
export function canCreateProject(role: Role): boolean {
  return administers(role) || role === "MANAGER";
}

/** Whether `role` may put someone other than themselves in charge of a project. */
export const canChooseProjectLead = administers;

/** A project is led by someone who can actually run it. */
export function canLeadProject(role: Role): boolean {
  return administers(role) || role === "MANAGER";
}

/** The actor's standing towards one project, as the database has it now. */
export interface ProjectRelation {
  role: Role;
  isLead: boolean;
  isMember: boolean;
  archived: boolean;
}

export interface ProjectAccess {
  view: boolean;
  /** Name, description, dates, status. */
  edit: boolean;
  changeLead: boolean;
  manageMembers: boolean;
  archive: boolean;
  restore: boolean;
  /** Create, edit, assign and cancel tasks. */
  manageTasks: boolean;
}

/**
 * Everything the actor may do with a project. Writes are all false while the
 * project is archived, except restoring it.
 */
export function projectAccess(relation: ProjectRelation): ProjectAccess {
  const { role, isLead, isMember, archived } = relation;
  const admin = administers(role);
  const onProject = isLead || isMember;
  const managerOnProject = role === "MANAGER" && onProject;
  const writable = !archived;

  return {
    view: admin || onProject,
    edit: writable && (admin || (role === "MANAGER" && isLead)),
    changeLead: writable && admin,
    manageMembers: writable && (admin || (role === "MANAGER" && isLead)),
    archive: writable && admin,
    restore: archived && admin,
    manageTasks: writable && (admin || managerOnProject),
  };
}

/**
 * Whether the actor may move a task to `to`.
 *
 * Whoever manages tasks may set any status. An employee on the project may
 * move a task that is assigned to them between the working statuses and to
 * done, and back; cancelling is a manager's decision, and so is reviving a
 * cancelled task.
 */
export function canChangeTaskStatus(input: {
  relation: ProjectRelation;
  isAssignee: boolean;
  from: TaskStatus;
  to: TaskStatus;
}): boolean {
  const { relation, isAssignee, from, to } = input;
  const access = projectAccess(relation);
  if (access.manageTasks) return true;
  if (relation.archived || !access.view || !isAssignee) return false;
  return from !== "CANCELLED" && to !== "CANCELLED";
}
