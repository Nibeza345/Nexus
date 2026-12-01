import "server-only";

import { recordActivity } from "@/server/audit/activity";
import { memberName, notify, purgeNotifications } from "@/server/notifications/notify";
import { db } from "@/server/db/client";
import { conflict, DomainError, forbidden, notFound } from "@/server/errors";
import { can } from "@/server/rbac/permissions";
import {
  decideLeave,
  decideMemberAction,
  decideOwnershipTransfer,
  ROLE_AFTER_TRANSFER,
  roleLabels,
  type Decision,
  type MemberAction,
  type MemberSnapshot,
  type MemberStatus,
  type Role,
} from "@/server/rbac/roles";
import { clearWorkProfile, releaseManagedDepartments } from "@/server/departments/lifecycle";
import { countLedProjects, reassignLedProjects, removeFromAllProjects } from "@/server/projects/lead";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { countActiveOwners, withOrganizationLock, type Tx } from "./transaction";

export interface MemberListItem {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: MemberStatus;
  jobTitle: string | null;
  joinedAt: Date;
  isSelf: boolean;
}

/**
 * The member directory. Everyone sees active members; suspended and removed
 * ones are shown only to roles that can manage membership.
 */
export async function listMembers(context: TenantContext): Promise<MemberListItem[]> {
  assertTenantContext(context);
  if (!can(context.role, "members:view")) throw forbidden("insufficient_role");
  const includeInactive = can(context.role, "members:view_inactive");

  const members = await db().organizationMember.findMany({
    where: {
      organizationId: context.organization.id,
      ...(includeInactive ? {} : { status: "ACTIVE" }),
    },
    select: {
      id: true,
      role: true,
      status: true,
      jobTitle: true,
      joinedAt: true,
      user: { select: { name: true, email: true } },
    },
    // Active first, then by rank (the enum is declared owner-first), then by name.
    orderBy: [{ status: "asc" }, { role: "asc" }, { user: { name: "asc" } }],
  });

  return members.map((member) => ({
    id: member.id,
    name: member.user.name,
    email: member.user.email,
    role: member.role,
    status: member.status,
    jobTitle: member.jobTitle,
    joinedAt: member.joinedAt,
    isSelf: member.id === context.membership.id,
  }));
}

/** Turns a rule's denial into the matching domain error. */
function enforce(decision: Decision): void {
  if (decision.allowed) return;
  switch (decision.reason) {
    case "insufficient_role":
    case "self_action":
      throw forbidden(decision.reason);
    default:
      throw conflict(decision.reason);
  }
}

/**
 * Loads a member of the context's organization, under the organization lock.
 *
 * The lookup key is (organizationId, memberId) with the organization taken
 * from the verified context. A member id that belongs to another
 * organization simply does not match, and is reported exactly like an id
 * that does not exist.
 */
async function loadTarget(tx: Tx, organizationId: string, memberId: string): Promise<MemberSnapshot> {
  const target = await tx.organizationMember.findUnique({
    where: { organizationId_id: { organizationId, id: memberId } },
    select: { id: true, role: true, status: true },
  });
  if (!target) throw notFound("member_not_found");
  return { memberId: target.id, role: target.role, status: target.status };
}

async function manageMember(
  context: TenantContext,
  targetMemberId: string,
  action: MemberAction,
): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    // Gate first: someone who may not manage members learns nothing about
    // whether the target exists.
    if (!can(actor.role, "members:manage")) throw forbidden("insufficient_role");

    const target = await loadTarget(tx, organizationId, targetMemberId);
    enforce(
      decideMemberAction({
        actor,
        target,
        action,
        activeOwnerCount: await countActiveOwners(tx, organizationId),
      }),
    );

    const where = { organizationId_id: { organizationId, id: target.memberId } };
    const audit = { organizationId, actorMemberId: actor.memberId, entityType: "member", entityId: target.memberId } as const;

    // A project's lead must be an active member (the database enforces it at
    // commit). Someone who is about to stop being active hands the projects
    // they lead to whoever is suspending or removing them: an owner or admin,
    // who can then choose a permanent lead. Suspension stays immediate.
    if (action.type === "suspend" || action.type === "remove") {
      await reassignLedProjects(tx, organizationId, target.memberId, actor.memberId);
      // A department's manager must be an active member too. Nobody is
      // appointed in their place: the department is left without a manager.
      await releaseManagedDepartments(
        tx,
        organizationId,
        target.memberId,
        actor.memberId,
        action.type === "suspend" ? "member_suspended" : "member_removed",
      );
    }

    switch (action.type) {
      case "change_role":
        await tx.organizationMember.update({ where, data: { role: action.newRole } });
        await recordActivity(tx, {
          ...audit,
          action: "member.role_changed",
          metadata: { from: target.role, to: action.newRole },
        });
        // An account notice: the person whose access just changed is told, whatever their preferences.
        await notify(tx, {
          organizationId,
          actorMemberId: actor.memberId,
          type: "ROLE_CHANGED",
          entityId: target.memberId,
          recipients: [target.memberId],
          title: `Your role is now ${roleLabels[action.newRole]}`,
          body: `${await memberName(tx, organizationId, actor.memberId)} changed your role from ${roleLabels[target.role]} to ${roleLabels[action.newRole]}.`,
        });
        break;
      case "suspend":
        await tx.organizationMember.update({ where, data: { status: "SUSPENDED" } });
        await recordActivity(tx, { ...audit, action: "member.suspended", metadata: { role: target.role } });
        break;
      case "reactivate":
        await tx.organizationMember.update({ where, data: { status: "ACTIVE" } });
        await recordActivity(tx, { ...audit, action: "member.reactivated", metadata: { role: target.role } });
        break;
      case "remove":
        // Deactivated, never deleted: their past actions keep an author.
        // Off every project first: project membership does not outlive
        // membership of the organization.
        await removeFromAllProjects(tx, organizationId, target.memberId, actor.memberId);
        // Their department and job title go with them: someone invited back
        // later starts with an empty work profile.
        await clearWorkProfile(tx, organizationId, target.memberId, actor.memberId, "member_removed");
        await tx.organizationMember.update({ where, data: { status: "REMOVED", removedAt: new Date() } });
        await recordActivity(tx, { ...audit, action: "member.removed", metadata: { role: target.role } });
        // Their notifications and preferences end with the membership (see purgeNotifications).
        await purgeNotifications(tx, organizationId, target.memberId);
        break;
    }
  });
}

export function changeMemberRole(context: TenantContext, memberId: string, newRole: Role): Promise<void> {
  return manageMember(context, memberId, { type: "change_role", newRole });
}

export function suspendMember(context: TenantContext, memberId: string): Promise<void> {
  return manageMember(context, memberId, { type: "suspend" });
}

export function reactivateMember(context: TenantContext, memberId: string): Promise<void> {
  return manageMember(context, memberId, { type: "reactivate" });
}

export function removeMember(context: TenantContext, memberId: string): Promise<void> {
  return manageMember(context, memberId, { type: "remove" });
}

/**
 * The caller leaves the organization. Refused for the last active owner,
 * who must transfer ownership (or delete the organization) first.
 */
export async function leaveOrganization(context: TenantContext): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    enforce(decideLeave({ actor, activeOwnerCount: await countActiveOwners(tx, organizationId) }));
    // Nobody is on hand to take over, so a lead cannot walk away from their
    // projects: an owner or admin chooses another lead first.
    if ((await countLedProjects(tx, organizationId, actor.memberId)) > 0) throw conflict("leads_projects");
    await removeFromAllProjects(tx, organizationId, actor.memberId, actor.memberId);
    await releaseManagedDepartments(tx, organizationId, actor.memberId, actor.memberId, "member_left");
    await clearWorkProfile(tx, organizationId, actor.memberId, actor.memberId, "member_left");

    await tx.organizationMember.update({
      where: { organizationId_id: { organizationId, id: actor.memberId } },
      data: { status: "REMOVED", removedAt: new Date() },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "member.left",
      entityType: "member",
      entityId: actor.memberId,
      metadata: { role: actor.role },
    });
    await purgeNotifications(tx, organizationId, actor.memberId);
  });
}

/**
 * Hands ownership to another active member: the target becomes OWNER and the
 * caller becomes ADMIN, in one transaction. This is the only way an owner's
 * own role changes, and at no point is the organization without an owner.
 */
export async function transferOwnership(context: TenantContext, targetMemberId: string): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    if (!can(actor.role, "organization:transfer_ownership")) throw forbidden("insufficient_role");

    const target = await loadTarget(tx, organizationId, targetMemberId);
    enforce(decideOwnershipTransfer({ actor, target }));

    // Promote first, then demote: even between the two statements there is
    // at least one owner.
    if (target.role !== "OWNER") {
      await tx.organizationMember.update({
        where: { organizationId_id: { organizationId, id: target.memberId } },
        data: { role: "OWNER" },
      });
    }
    await tx.organizationMember.update({
      where: { organizationId_id: { organizationId, id: actor.memberId } },
      data: { role: ROLE_AFTER_TRANSFER },
    });

    // Defence in depth: assert the invariant before committing.
    if ((await countActiveOwners(tx, organizationId)) < 1) {
      throw new DomainError("conflict", "last_owner");
    }

    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "ownership.transferred",
      entityType: "member",
      entityId: target.memberId,
      metadata: {
        previousOwnerMemberId: actor.memberId,
        previousOwnerNewRole: ROLE_AFTER_TRANSFER,
        newOwnerPreviousRole: target.role,
      },
    });
    if (target.role !== "OWNER") {
      await notify(tx, {
        organizationId,
        actorMemberId: actor.memberId,
        type: "ROLE_CHANGED",
        entityId: target.memberId,
        recipients: [target.memberId],
        title: `Your role is now ${roleLabels.OWNER}`,
        body: `${await memberName(tx, organizationId, actor.memberId)} transferred ownership of the organization to you.`,
      });
    }
  });
}
