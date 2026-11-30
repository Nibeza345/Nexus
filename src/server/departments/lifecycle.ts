import "server-only";

import { recordActivity } from "@/server/audit/activity";
import type { Tx } from "@/server/organizations/transaction";

/**
 * What happens to a member's place in the organization's structure when
 * their membership changes. Called by the membership services, inside their
 * transaction and under the organization lock.
 *
 * The rules, and why:
 *
 * - A department's manager is an active member (the database enforces it at
 *   commit, NX005). So when someone is suspended, removed, or leaves, every
 *   department they manage is left without a manager. Nobody is appointed in
 *   their place: who manages a department is a decision, not a default.
 *
 * - A suspended member keeps their department and job title. Suspension is
 *   temporary; reactivating them puts them back where they were. They do not
 *   get a manager designation back.
 *
 * - A removed member, or one who leaves, has their department and job title
 *   cleared. If the same person is invited back later they start with an
 *   empty work profile rather than quietly resuming an old one.
 */

type Reason = "member_suspended" | "member_removed" | "member_left";

/** Clears the manager of every department `memberId` manages. Returns how many. */
export async function releaseManagedDepartments(
  tx: Tx,
  organizationId: string,
  memberId: string,
  actorMemberId: string,
  reason: Reason,
): Promise<number> {
  const departments = await tx.department.findMany({
    where: { organizationId, managerMemberId: memberId },
    select: { id: true },
  });

  for (const department of departments) {
    await tx.department.update({
      where: { organizationId_id: { organizationId, id: department.id } },
      data: { managerMemberId: null },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId,
      action: "department.manager_changed",
      entityType: "department",
      entityId: department.id,
      metadata: { fromMemberId: memberId, toMemberId: null, reason },
    });
  }
  return departments.length;
}

/** Clears a departing member's department and job title. */
export async function clearWorkProfile(
  tx: Tx,
  organizationId: string,
  memberId: string,
  actorMemberId: string,
  reason: "member_removed" | "member_left",
): Promise<void> {
  const member = await tx.organizationMember.findUnique({
    where: { organizationId_id: { organizationId, id: memberId } },
    select: { departmentId: true, jobTitle: true },
  });
  if (!member || (member.departmentId === null && member.jobTitle === null)) return;

  await tx.organizationMember.update({
    where: { organizationId_id: { organizationId, id: memberId } },
    data: { departmentId: null, jobTitle: null },
  });
  if (member.departmentId !== null) {
    await recordActivity(tx, {
      organizationId,
      actorMemberId,
      action: "employee.department_changed",
      entityType: "member",
      entityId: memberId,
      metadata: { fromDepartmentId: member.departmentId, toDepartmentId: null, reason },
    });
  }
}
