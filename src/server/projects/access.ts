import "server-only";

import { db } from "@/server/db/client";
import { conflict, forbidden, invalid, notFound } from "@/server/errors";
import type { CurrentActor, Tx } from "@/server/organizations/transaction";
import { projectAccess, type ProjectAccess, type ProjectRelation, type ProjectStatus } from "@/server/rbac/projects";
import type { Role } from "@/server/rbac/roles";

/**
 * Loading a project for someone, and deciding what they may do with it.
 *
 * Every project and task operation starts here. The lookup key is always
 * (organization id from the verified TenantContext, project id), so a
 * project of another organization is not found, exactly like one that does
 * not exist. A project the actor may not see is reported the same way: the
 * caller cannot tell "not yours" from "no such project".
 */

type Reader = Tx | ReturnType<typeof db>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Ids arrive from URLs and forms. One that is not a UUID matches nothing. */
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

export interface LoadedProject {
  id: string;
  name: string;
  status: ProjectStatus;
  leadMemberId: string;
  archivedAt: Date | null;
  relation: ProjectRelation;
  access: ProjectAccess;
}

/** Who is asking: the member id and role as currently stored. */
export interface Viewer {
  memberId: string;
  role: Role;
}

export const viewerOf = (actor: CurrentActor): Viewer => ({ memberId: actor.memberId, role: actor.role });

/**
 * The project, with the viewer's relation to it and the resulting access.
 * Throws not-found unless the viewer may see it.
 */
export async function loadProject(
  reader: Reader,
  organizationId: string,
  viewer: Viewer,
  projectId: unknown,
): Promise<LoadedProject> {
  if (!isUuid(projectId)) throw notFound("project_not_found");

  const project = await reader.project.findUnique({
    where: { organizationId_id: { organizationId, id: projectId } },
    select: {
      id: true,
      name: true,
      status: true,
      leadMemberId: true,
      archivedAt: true,
      members: { where: { memberId: viewer.memberId }, select: { id: true } },
    },
  });
  if (!project) throw notFound("project_not_found");

  const relation: ProjectRelation = {
    role: viewer.role,
    isLead: project.leadMemberId === viewer.memberId,
    isMember: project.members.length > 0,
    archived: project.archivedAt !== null,
  };
  const access = projectAccess(relation);
  if (!access.view) throw notFound("project_not_found");

  return {
    id: project.id,
    name: project.name,
    status: project.status,
    leadMemberId: project.leadMemberId,
    archivedAt: project.archivedAt,
    relation,
    access,
  };
}

/**
 * Requires one capability on a project the viewer can already see.
 *
 * If the only thing in the way is that the project is archived, say so
 * (a conflict the user can resolve); otherwise it is a matter of role.
 */
export function requireProjectAccess(project: LoadedProject, capability: keyof ProjectAccess): void {
  if (project.access[capability]) return;
  const ifNotArchived = projectAccess({ ...project.relation, archived: false });
  if (project.relation.archived && ifNotArchived[capability]) throw conflict("project_archived");
  throw forbidden("insufficient_role");
}

/** Prisma filter for the projects a viewer may see. */
export function visibleProjects(organizationId: string, viewer: Viewer) {
  const all = viewer.role === "OWNER" || viewer.role === "ADMIN";
  return {
    organizationId,
    ...(all
      ? {}
      : { OR: [{ leadMemberId: viewer.memberId }, { members: { some: { memberId: viewer.memberId } } }] }),
  };
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A calendar date (YYYY-MM-DD) as stored in a `date` column: midnight UTC.
 * Rejects strings that are not real dates (2026-02-30).
 */
export function parseDate(value: string): Date {
  const match = DATE.exec(value);
  const date = match ? new Date(`${value}T00:00:00.000Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw invalid("invalid_input");
  }
  return date;
}

export const formatDate = (date: Date): string => date.toISOString().slice(0, 10);

// Control characters have no place in a name, and PostgreSQL cannot store
// NUL in text at all. Multi-line text may contain tabs and line breaks.
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_EXCEPT_WHITESPACE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Trims and bounds a required single line of text. */
export function requiredText(value: unknown, max: number): string {
  if (typeof value !== "string") throw invalid("invalid_input");
  const text = value.trim();
  if (text.length === 0 || text.length > max || CONTROL.test(text)) throw invalid("invalid_input");
  return text;
}

/** Trims and bounds optional text; empty becomes null. */
export function optionalText(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid("invalid_input");
  const text = value.trim();
  if (text.length > max || CONTROL_EXCEPT_WHITESPACE.test(text)) throw invalid("invalid_input");
  return text.length === 0 ? null : text;
}

export const PROJECT_NAME_MAX = 120;
export const TASK_TITLE_MAX = 200;
export const DESCRIPTION_MAX = 4000;
