import "server-only";

import { recordActivity } from "@/server/audit/activity";
import type { Tx } from "@/server/organizations/transaction";

/**
 * Keeping "a project's lead is an active member" true when a member stops
 * being active.
 *
 * The database enforces the rule at commit (SQLSTATE NX004), so a member who
 * leads projects cannot simply be suspended or removed. These helpers let
 * the membership services deal with that inside the same transaction.
 */

/** How many projects (archived ones included) a member leads. */
export function countLedProjects(tx: Tx, organizationId: string, memberId: string): Promise<number> {
  return tx.project.count({ where: { organizationId, leadMemberId: memberId } });
}

/**
 * Hands every project led by `fromMemberId` to `toMemberId`, who is put on
 * each project first. Returns the number of projects handed over.
 *
 * The caller holds the organization lock and has established that
 * `toMemberId` is an active member who may lead a project (in practice the
 * owner or admin who is suspending or removing the former lead).
 * The former lead stays on the projects as an ordinary member; whether they
 * can still see them is then decided by their membership status.
 */
export async function reassignLedProjects(
  tx: Tx,
  organizationId: string,
  fromMemberId: string,
  toMemberId: string,
): Promise<number> {
  const projects = await tx.project.findMany({
    where: { organizationId, leadMemberId: fromMemberId },
    select: { id: true },
  });

  for (const project of projects) {
    await tx.projectMember.upsert({
      where: { organizationId_projectId_memberId: { organizationId, projectId: project.id, memberId: toMemberId } },
      create: { organizationId, projectId: project.id, memberId: toMemberId, addedByMemberId: toMemberId },
      update: {},
    });
    await tx.project.update({
      where: { organizationId_id: { organizationId, id: project.id } },
      data: { leadMemberId: toMemberId },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: toMemberId,
      action: "project.lead_changed",
      entityType: "project",
      entityId: project.id,
      metadata: { fromMemberId, toMemberId },
    });
  }
  return projects.length;
}

/**
 * Takes a member off every project they are on, when they are removed from
 * the organization or leave it. Their tasks become unassigned, as when
 * someone is taken off a single project; nothing is deleted.
 *
 * Why: membership of a project must not outlive membership of the
 * organization. If the same person is invited back later, possibly with a
 * lesser role, they start with no projects rather than quietly regaining
 * every project they were once on.
 *
 * The caller holds the organization lock and has already made sure the
 * member leads no project (the database refuses the delete otherwise).
 * Suspension does not call this: it is temporary, and reactivating someone
 * puts them back exactly where they were.
 */
export async function removeFromAllProjects(
  tx: Tx,
  organizationId: string,
  memberId: string,
  actorMemberId: string,
): Promise<number> {
  const memberships = await tx.projectMember.findMany({
    where: { organizationId, memberId },
    select: { id: true, projectId: true },
  });

  for (const membership of memberships) {
    const unassigned = await tx.task.updateMany({
      where: { organizationId, projectId: membership.projectId, assigneeMemberId: memberId },
      data: { assigneeMemberId: null },
    });
    await tx.projectMember.delete({ where: { id: membership.id } });
    await recordActivity(tx, {
      organizationId,
      actorMemberId,
      action: "project.member_removed",
      entityType: "project",
      entityId: membership.projectId,
      metadata: { memberId, tasksUnassigned: unassigned.count },
    });
  }
  return memberships.length;
}
