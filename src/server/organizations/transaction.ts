import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db/client";
import { getSqlState } from "@/server/db/errors";
import { NexusSqlState } from "@/server/db/sqlstate";
import { conflict, notFound } from "@/server/errors";
import type { MemberSnapshot } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

export type Tx = Prisma.TransactionClient;

/** The actor as the database describes them inside the transaction. */
export interface CurrentActor extends MemberSnapshot {
  userId: string;
}

/**
 * Runs `work` in a transaction that holds a row lock on the organization.
 *
 * Why the lock: every rule about membership depends on more than one row
 * ("is the actor still an owner?", "is there another active owner?"). Two
 * requests evaluating those rules at the same time could each see a state
 * the other is about to change, and both proceed. Locking the organization
 * row first makes all administrative changes to one organization run one
 * after another, so each sees the committed result of the one before.
 *
 * Why the actor is re-read: the TenantContext was loaded at the start of the
 * request. By now the actor may have been demoted, suspended or removed. The
 * role and status used for authorization are the ones read here, under the
 * lock, never the ones in the context.
 */
export async function withOrganizationLock<T>(
  context: TenantContext,
  work: (tx: Tx, actor: CurrentActor) => Promise<T>,
): Promise<T> {
  assertTenantContext(context);
  const organizationId = context.organization.id;

  return runMappingOwnerInvariant(() => lockedTransaction(context, organizationId, work));
}

/**
 * The services refuse to remove the last owner before the database has to.
 * If one ever fails to, PostgreSQL rejects the commit (SQLSTATE NX003); this
 * turns that into the same domain error instead of an unexplained failure.
 */
async function runMappingOwnerInvariant<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const state = getSqlState(error);
    if (state === NexusSqlState.organizationWithoutOwner) throw conflict("last_owner");
    // Likewise for a project that would be left with a lead who is not an
    // active member: the services hand such projects on first.
    if (state === NexusSqlState.projectLeadNotActive) throw conflict("leads_projects");
    // The services check these first too; this is the database's refusal
    // reaching us only if one of them ever fails to.
    if (state === NexusSqlState.departmentManagerNotActive) throw conflict("member_not_active");
    if (state === NexusSqlState.archivedDepartmentInUse) throw conflict("department_archived");
    // Financial records. The services refuse these before the database has
    // to; if one ever does not, the refusal is reported as what it is.
    if (state === NexusSqlState.issuedInvoiceImmutable) throw conflict("invoice_not_draft");
    if (state === NexusSqlState.paymentImmutable) throw conflict("payment_already_reversed");
    if (state === NexusSqlState.invoiceInconsistent) throw conflict("payment_exceeds_balance");
    if (state === NexusSqlState.expenseImmutable) throw conflict("expense_wrong_status");
    throw error;
  }
}

function lockedTransaction<T>(
  context: TenantContext,
  organizationId: string,
  work: (tx: Tx, actor: CurrentActor) => Promise<T>,
): Promise<T> {
  return db().$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM organizations
         WHERE id = ${organizationId}::uuid AND deleted_at IS NULL
           FOR UPDATE`;
      if (locked.length === 0) throw notFound("organization_not_found");

      const membership = await tx.organizationMember.findUnique({
        where: { organizationId_id: { organizationId, id: context.membership.id } },
        select: { id: true, userId: true, role: true, status: true },
      });
      // The membership behind the context is gone or no longer active: to
      // this user the organization is now as good as nonexistent.
      if (!membership || membership.userId !== context.user.id || membership.status !== "ACTIVE") {
        throw notFound("organization_not_found");
      }

      return work(tx, {
        memberId: membership.id,
        userId: membership.userId,
        role: membership.role,
        status: membership.status,
      });
    },
    // Waiting for the lock is expected under contention; do not give up early.
    { maxWait: 10_000, timeout: 20_000 },
  );
}

/** Number of ACTIVE owners, counted under the organization lock. */
export function countActiveOwners(tx: Tx, organizationId: string): Promise<number> {
  return tx.organizationMember.count({
    where: { organizationId, role: "OWNER", status: "ACTIVE" },
  });
}
