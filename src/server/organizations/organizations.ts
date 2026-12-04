import "server-only";

import { slugProblem } from "@/features/organizations/slug";
import { normalizeOrganizationName } from "@/lib/organization-name";
import { recordActivity } from "@/server/audit/activity";
import { db } from "@/server/db/client";
import { conflict, forbidden, invalid, rateLimited } from "@/server/errors";
import { can } from "@/server/rbac/permissions";
import { MEMBER_STATUSES, ROLES, type MemberStatus, type Role } from "@/server/rbac/roles";
import { consumeRateLimit, rateLimitKey } from "@/server/security/rate-limit";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import {
  ORGANIZATION_CREATION_ACTION,
  ORGANIZATION_CREATION_PER_IP,
  ORGANIZATION_CREATION_WINDOW_MS,
  ORGANIZATIONS_PER_USER_PER_DAY,
} from "./limits";
import { withOrganizationLock } from "./transaction";

export interface OrganizationSummary {
  slug: string;
  name: string;
  brandColor: string | null;
  role: Role;
}

export interface OrganizationSettings {
  name: string;
  slug: string;
  brandColor: string | null;
  currency: string;
  timezone: string;
  createdAt: Date;
}

export interface OrganizationSettingsInput {
  name: string;
  brandColor: string | null;
  currency: string;
  timezone: string;
}

/**
 * Creates an organization with its creator as the first, active OWNER.
 *
 * Organization, membership and audit entry are written in one transaction:
 * either all three exist or none do, so an organization can never be
 * observed without an owner.
 *
 * `userId` must come from the verified session, never from request data.
 */
export async function createOrganization(
  userId: string,
  input: { name: string; slug: string },
  options: { now?: Date } = {},
): Promise<{ slug: string }> {
  const name = normalizeOrganizationName(input.name);
  if (name === null) throw invalid("invalid_input");
  const problem = slugProblem(input.slug);
  if (problem) throw invalid(problem);
  const since = new Date((options.now ?? new Date()).getTime() - ORGANIZATION_CREATION_WINDOW_MS);

  try {
    return await db().$transaction(async (tx) => {
      // One creation at a time per user, so the count below cannot be raced
      // by parallel requests (from one session or from several).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`organization-create:${userId}`}, 0))`;

      // Counted from the audit trail, which is append-only: deleting an
      // organization does not give the allowance back.
      const [recent] = await tx.$queryRaw<{ created: number }[]>`
        SELECT count(*)::int AS created
          FROM activity_logs a
          JOIN organization_members m ON m.id = a.actor_member_id
         WHERE a.action = 'organization.created'
           AND m.user_id = ${userId}::uuid
           AND a.created_at > ${since}`;
      if ((recent?.created ?? 0) >= ORGANIZATIONS_PER_USER_PER_DAY) throw rateLimited();

      const organization = await tx.organization.create({
        data: { name, slug: input.slug },
        select: { id: true, slug: true },
      });
      const owner = await tx.organizationMember.create({
        data: { organizationId: organization.id, userId, role: "OWNER", status: "ACTIVE" },
        select: { id: true },
      });
      await recordActivity(tx, {
        organizationId: organization.id,
        actorMemberId: owner.id,
        action: "organization.created",
        entityType: "organization",
        entityId: organization.id,
        metadata: { name, slug: organization.slug },
      });
      return { slug: organization.slug };
    });
  } catch (error) {
    // The only unique column written here is the slug. This also covers a
    // soft-deleted organization that still holds it.
    if (isUniqueViolation(error)) throw conflict("slug_taken");
    throw error;
  }
}

/**
 * `createOrganization` as a request reaches it: behind the per-address limit.
 *
 * `clientIp` must be the address established by the trusted resolver
 * (`requestClientIp`), or null when none could be: never a header value read
 * directly. Null requests share one bucket.
 *
 * The address limit is consumed first and counts every attempt, successful
 * or not. It is one atomic statement on the `rate_limits` table, keyed by
 * address and nothing else, so it is shared by every user and every
 * organization behind that address and needs no lock of its own. An attempt
 * it refuses never reaches `createOrganization`: it creates nothing and
 * uses none of the user's daily allowance.
 */
export async function createOrganizationForClient(
  userId: string,
  input: { name: string; slug: string },
  clientIp: string | null,
  options: { now?: Date } = {},
): Promise<{ slug: string }> {
  const decision = await consumeRateLimit(
    rateLimitKey(clientIp, ORGANIZATION_CREATION_ACTION),
    ORGANIZATION_CREATION_PER_IP,
    (options.now ?? new Date()).getTime(),
  );
  if (!decision.allowed) throw rateLimited();
  return createOrganization(userId, input, options);
}

/**
 * Organizations the user is an ACTIVE member of. Deleted organizations and
 * suspended or removed memberships do not appear.
 */
export async function listOrganizationsForUser(userId: string): Promise<OrganizationSummary[]> {
  const memberships = await db().organizationMember.findMany({
    where: { userId, status: "ACTIVE", organization: { deletedAt: null } },
    select: { role: true, organization: { select: { slug: true, name: true, brandColor: true } } },
    orderBy: { organization: { name: "asc" } },
  });
  return memberships.map(({ role, organization }) => ({ ...organization, role }));
}

/** Settings as any member may see them. */
export async function getOrganizationSettings(context: TenantContext): Promise<OrganizationSettings> {
  assertTenantContext(context);
  if (!can(context.role, "organization:view")) throw forbidden("insufficient_role");

  // Scoped by the context's organization id and nothing else.
  return db().organization.findFirstOrThrow({
    where: { id: context.organization.id, deletedAt: null },
    select: { name: true, slug: true, brandColor: true, currency: true, timezone: true, createdAt: true },
  });
}

/** Head counts for the overview page, from the membership table. */
export async function getMembershipCounts(context: TenantContext): Promise<{
  active: number;
  byRole: Record<Role, number>;
  byStatus: Record<MemberStatus, number> | null;
}> {
  assertTenantContext(context);
  if (!can(context.role, "members:view")) throw forbidden("insufficient_role");

  const groups = await db().organizationMember.groupBy({
    by: ["role", "status"],
    where: { organizationId: context.organization.id },
    _count: { _all: true },
  });

  const byRole = Object.fromEntries(ROLES.map((role) => [role, 0])) as Record<Role, number>;
  const byStatus = Object.fromEntries(MEMBER_STATUSES.map((status) => [status, 0])) as Record<MemberStatus, number>;
  for (const group of groups) {
    byStatus[group.status] += group._count._all;
    if (group.status === "ACTIVE") byRole[group.role] += group._count._all;
  }

  return {
    active: byStatus.ACTIVE,
    byRole,
    // Suspended and removed members are visible to those who manage them.
    byStatus: can(context.role, "members:view_inactive") ? byStatus : null,
  };
}

/**
 * Updates organization settings. Authorized against the actor's role as it
 * is in the database at the moment of the change.
 */
export async function updateOrganizationSettings(
  context: TenantContext,
  input: OrganizationSettingsInput,
): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "organization:update")) throw forbidden("insufficient_role");

    const organizationId = context.organization.id;
    const current = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true, brandColor: true, currency: true, timezone: true },
    });
    // Checked here as well as in the form: the service is the boundary.
    const name = normalizeOrganizationName(input.name);
    if (name === null) throw invalid("invalid_input");
    const next = {
      name,
      brandColor: input.brandColor,
      currency: input.currency,
      timezone: input.timezone,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
      (field) => next[field] !== current[field],
    );
    if (changed.length === 0) return;

    await tx.organization.update({ where: { id: organizationId }, data: next });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "organization.updated",
      entityType: "organization",
      entityId: organizationId,
      // Which settings changed, not their values.
      metadata: { fields: changed },
    });
  });
}

/**
 * Deletes an organization. This is a soft delete: the row is marked and
 * every lookup ignores it from then on, so it becomes unreachable at once,
 * for its owner included. Nothing is cascaded or physically removed; its
 * members, history and audit trail stay intact, and its slug stays taken.
 *
 * `confirmation` must equal the slug, as typed by the owner.
 */
export async function deleteOrganization(context: TenantContext, confirmation: string): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "organization:delete")) throw forbidden("insufficient_role");
    if (confirmation !== context.organization.slug) throw conflict("confirmation_mismatch");

    const organizationId = context.organization.id;
    const now = new Date();
    await tx.organization.update({ where: { id: organizationId }, data: { deletedAt: now } });
    // Outstanding invitations die with the organization. Acceptance already
    // refuses a deleted organization; this keeps the records truthful too.
    const revoked = await tx.invitation.updateMany({
      where: { organizationId, status: "PENDING" },
      data: { status: "REVOKED", respondedAt: now },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "organization.deleted",
      entityType: "organization",
      entityId: organizationId,
      metadata: { pendingInvitationsRevoked: revoked.count },
    });
  });
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}
