import "server-only";

import type { InvitationStatus } from "@/generated/prisma/client";
import { recordActivity } from "@/server/audit/activity";
import { memberName, notify, purgeNotifications } from "@/server/notifications/notify";
import { db } from "@/server/db/client";
import { conflict, forbidden, notFound } from "@/server/errors";
import { can } from "@/server/rbac/permissions";
import { canInviteAs, roleLabels, type Role } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import type { InvitationDelivery } from "./invitation-email";
import {
  generateInvitationToken,
  hashInvitationToken,
  INVITATION_LIFETIME_MS,
  INVITATION_MAX_SENDS,
  INVITATION_RESEND_COOLDOWN_MS,
  isInvitationToken,
  maskEmail,
  normalizeEmail,
} from "./invitation-token";
import { withOrganizationLock, type CurrentActor, type Tx } from "./transaction";

/**
 * Organization invitations.
 *
 * Two sides, with different kinds of proof:
 *
 * - Managing invitations (invite, resend, revoke, list) is done by a member
 *   and takes a TenantContext. Like every membership change it runs under
 *   the organization lock with the actor re-read, so permission is judged on
 *   the actor's role as it is in the database at that moment.
 *
 * - Responding to one (preview, accept, decline) is done by someone who is
 *   not a member yet, so there is no TenantContext. The proof is the token.
 *   Everything else, which organization, which role, which email, is read
 *   from the invitation row it identifies. Nothing the client sends can
 *   change any of those.
 *
 * Clock: `options.now` exists so tests can move time. Production callers
 * never pass it.
 */

interface Clock {
  now?: Date;
}

export type InvitationDisplayStatus = InvitationStatus;

export interface InvitationListItem {
  id: string;
  email: string;
  role: Role;
  /** PENDING invitations past their expiry are reported as EXPIRED. */
  status: InvitationDisplayStatus;
  expiresAt: Date;
  lastSentAt: Date;
  sendCount: number;
  invitedByName: string;
  /** Whether the viewer may resend or revoke it (its role is within their reach). */
  manageable: boolean;
}

export interface InvitationPreview {
  organizationName: string;
  role: Role;
  inviterName: string;
  /** Masked: enough for the recipient to recognise which address was invited. */
  emailHint: string;
  expiresAt: Date;
}

export type AcceptanceOutcome = "joined" | "reactivated" | "already_member";

/**
 * Lock order, for every operation in this file: the organization row first,
 * then the address slot. Never the other way round.
 *
 * The order matters because every write here also inserts an audit entry,
 * and that insert takes a key-share lock on the organization row through its
 * foreign key. An operation that held the slot and then reached for the
 * organization, while another held the organization and waited for the
 * slot, would deadlock. (Declining once did exactly that.)
 *
 * Consequence: every change to an invitation happens under its
 * organization's row lock, so changes to one organization's invitations run
 * strictly one after another. That alone is enough for correctness. The
 * address slot lock below is a second, narrower layer: it documents the unit
 * that must not be raced (one address in one organization) and keeps
 * holding if a future operation ever takes a weaker organization lock. The
 * partial unique index on pending invitations is the third.
 */
async function lockLiveOrganization(tx: Tx, organizationId: string): Promise<{ id: string; slug: string } | null> {
  const [organization] = await tx.$queryRaw<{ id: string; slug: string }[]>`
    SELECT id, slug FROM organizations
     WHERE id = ${organizationId}::uuid AND deleted_at IS NULL
       FOR UPDATE`;
  return organization ?? null;
}

/** Serializes everything that concerns one address in one organization. */
async function lockInvitationSlot(tx: Tx, organizationId: string, email: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`invitation:${organizationId}:${email}`}, 0))`;
}

/**
 * Marks PENDING invitations for an address whose time has run out as
 * EXPIRED, so they stop occupying the "one pending invitation per address"
 * slot. Expiry cannot be part of the unique index (index predicates cannot
 * depend on the current time), so it is settled here, under the slot lock,
 * before anything is created or resent.
 */
async function expireStale(tx: Tx, organizationId: string, email: string, now: Date): Promise<void> {
  const stale = await tx.invitation.findMany({
    where: { organizationId, email, status: "PENDING", expiresAt: { lte: now } },
    select: { id: true },
  });
  for (const invitation of stale) {
    await tx.invitation.update({ where: { id: invitation.id }, data: { status: "EXPIRED" } });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: null,
      action: "invitation.expired",
      entityType: "invitation",
      entityId: invitation.id,
      metadata: {},
    });
  }
}

function requireInvitePermission(actor: CurrentActor, role: Role): void {
  if (!can(actor.role, "invitations:manage")) throw forbidden("insufficient_role");
  // Nobody may invite an owner, and an admin may not invite an admin.
  if (!canInviteAs(actor.role, role)) throw forbidden("insufficient_role");
}

/** Issues a fresh token for an existing pending invitation and extends it. */
async function rotate(
  tx: Tx,
  actor: CurrentActor,
  invitation: { id: string; organizationId: string; role: Role; lastSentAt: Date; sendCount: number },
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  if (now.getTime() - invitation.lastSentAt.getTime() < INVITATION_RESEND_COOLDOWN_MS) {
    throw conflict("invitation_resend_too_soon");
  }
  if (invitation.sendCount >= INVITATION_MAX_SENDS) throw conflict("invitation_send_limit");

  const { token, tokenHash } = generateInvitationToken();
  const expiresAt = new Date(now.getTime() + INVITATION_LIFETIME_MS);
  const sendCount = invitation.sendCount + 1;
  // Replacing the hash is what kills the previous link.
  await tx.invitation.update({
    where: { id: invitation.id },
    data: { tokenHash, expiresAt, lastSentAt: now, sendCount },
  });
  await recordActivity(tx, {
    organizationId: invitation.organizationId,
    actorMemberId: actor.memberId,
    action: "invitation.resent",
    entityType: "invitation",
    entityId: invitation.id,
    metadata: { role: invitation.role, sendCount },
  });
  return { token, expiresAt };
}

/**
 * Invites an email address to the organization with a role.
 *
 * If the address already has a live pending invitation with the same role,
 * this resends it (new token, new expiry) instead of creating a second one.
 * Returns what must be emailed; the caller sends it after this returns,
 * which is after the transaction has committed.
 */
export async function inviteMember(
  context: TenantContext,
  input: { email: string; role: Role },
  options: Clock = {},
): Promise<{ outcome: "created" | "resent"; delivery: InvitationDelivery }> {
  const now = options.now ?? new Date();
  const email = normalizeEmail(input.email);
  const organizationId = context.organization.id;

  try {
    return await withOrganizationLock(context, async (tx, actor) => {
      requireInvitePermission(actor, input.role);
      await lockInvitationSlot(tx, organizationId, email);

      // Someone who is already in (or suspended from) the organization is
      // managed as a member, not invited. A removed member may be invited
      // back; accepting then reactivates them.
      const existing = await tx.organizationMember.findFirst({
        where: { organizationId, user: { email }, status: { in: ["ACTIVE", "SUSPENDED"] } },
        select: { id: true },
      });
      if (existing) throw conflict("already_member");

      await expireStale(tx, organizationId, email, now);

      const pending = await tx.invitation.findFirst({
        where: { organizationId, email, status: "PENDING" },
        select: { id: true, organizationId: true, role: true, lastSentAt: true, sendCount: true },
      });

      const base = {
        email,
        organizationName: context.organization.name,
        inviterName: context.user.name,
      };

      if (pending) {
        // Changing the role of an outstanding invitation is not something an
        // "invite again" should do quietly.
        if (pending.role !== input.role) throw conflict("invitation_exists");
        const { token, expiresAt } = await rotate(tx, actor, pending, now);
        return { outcome: "resent" as const, delivery: { ...base, token, role: pending.role, expiresAt } };
      }

      const { token, tokenHash } = generateInvitationToken();
      const expiresAt = new Date(now.getTime() + INVITATION_LIFETIME_MS);
      const invitation = await tx.invitation.create({
        data: {
          organizationId,
          email,
          role: input.role,
          tokenHash,
          expiresAt,
          invitedByMemberId: actor.memberId,
          lastSentAt: now,
        },
        select: { id: true },
      });
      await recordActivity(tx, {
        organizationId,
        actorMemberId: actor.memberId,
        action: "invitation.created",
        entityType: "invitation",
        entityId: invitation.id,
        metadata: { role: input.role },
      });
      return { outcome: "created" as const, delivery: { ...base, token, role: input.role, expiresAt } };
    });
  } catch (error) {
    // The partial unique index is the backstop for "one pending invitation
    // per address". The locks above mean it should never fire; if it does,
    // it is reported as the conflict it is, not as a failure.
    if (isUniqueViolation(error)) throw conflict("invitation_exists");
    throw error;
  }
}

/**
 * Loads an invitation of the context's organization for management.
 * Looked up by (organizationId from the context, id), so an id from another
 * organization is not found, exactly like one that does not exist.
 */
async function loadManaged(tx: Tx, actor: CurrentActor, organizationId: string, invitationId: string) {
  if (!can(actor.role, "invitations:manage")) throw forbidden("insufficient_role");

  const invitation = await tx.invitation.findUnique({
    where: { organizationId_id: { organizationId, id: invitationId } },
    select: {
      id: true,
      organizationId: true,
      email: true,
      role: true,
      status: true,
      expiresAt: true,
      lastSentAt: true,
      sendCount: true,
    },
  });
  if (!invitation) throw notFound("invitation_not_found");
  // An admin cannot resend or revoke an invitation to become an admin.
  if (!canInviteAs(actor.role, invitation.role)) throw forbidden("insufficient_role");

  await lockInvitationSlot(tx, organizationId, invitation.email);
  // Re-read under the slot lock: it may have been accepted a moment ago.
  return tx.invitation.findUniqueOrThrow({
    where: { id: invitation.id },
    select: {
      id: true,
      organizationId: true,
      email: true,
      role: true,
      status: true,
      expiresAt: true,
      lastSentAt: true,
      sendCount: true,
    },
  });
}

/** Sends a pending invitation again with a new token. The old link stops working. */
export async function resendInvitation(
  context: TenantContext,
  invitationId: string,
  options: Clock = {},
): Promise<{ delivery: InvitationDelivery }> {
  const now = options.now ?? new Date();

  return withOrganizationLock(context, async (tx, actor) => {
    const invitation = await loadManaged(tx, actor, context.organization.id, invitationId);
    if (invitation.status !== "PENDING" || invitation.expiresAt <= now) {
      throw conflict("invitation_not_pending");
    }

    const { token, expiresAt } = await rotate(tx, actor, invitation, now);
    return {
      delivery: {
        email: invitation.email,
        token,
        role: invitation.role,
        organizationName: context.organization.name,
        inviterName: context.user.name,
        expiresAt,
      },
    };
  });
}

/** Withdraws a pending invitation. Its link stops working immediately. */
export async function revokeInvitation(
  context: TenantContext,
  invitationId: string,
  options: Clock = {},
): Promise<void> {
  const now = options.now ?? new Date();

  await withOrganizationLock(context, async (tx, actor) => {
    const invitation = await loadManaged(tx, actor, context.organization.id, invitationId);
    if (invitation.status !== "PENDING") throw conflict("invitation_not_pending");

    await tx.invitation.update({
      where: { id: invitation.id },
      data: { status: "REVOKED", respondedAt: now },
    });
    await recordActivity(tx, {
      organizationId: invitation.organizationId,
      actorMemberId: actor.memberId,
      action: "invitation.revoked",
      entityType: "invitation",
      entityId: invitation.id,
      metadata: { reason: "revoked_by_member" },
    });
  });
}

/** Outstanding invitations, newest first. Owners and admins only. */
export async function listInvitations(
  context: TenantContext,
  options: Clock = {},
): Promise<InvitationListItem[]> {
  assertTenantContext(context);
  if (!can(context.role, "invitations:manage")) throw forbidden("insufficient_role");
  const now = options.now ?? new Date();

  const invitations = await db().invitation.findMany({
    where: { organizationId: context.organization.id, status: "PENDING" },
    select: {
      id: true,
      email: true,
      role: true,
      expiresAt: true,
      lastSentAt: true,
      sendCount: true,
      invitedBy: { select: { user: { select: { name: true } } } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });

  // The token hash is never selected, so it cannot leave this function.
  return invitations.map((invitation) => ({
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    status: invitation.expiresAt <= now ? "EXPIRED" : "PENDING",
    expiresAt: invitation.expiresAt,
    lastSentAt: invitation.lastSentAt,
    sendCount: invitation.sendCount,
    invitedByName: invitation.invitedBy.user.name,
    manageable: canInviteAs(context.role, invitation.role),
  }));
}

// ---------------------------------------------------------------------------
// The recipient's side. No TenantContext: the token is the proof.
// ---------------------------------------------------------------------------

/**
 * What to show someone who opens an invitation link, or null.
 *
 * Read-only: opening a link never changes anything. Null is the single
 * answer for a token that is malformed, unknown, expired, revoked, declined,
 * already used, or whose organization was deleted.
 */
export async function previewInvitation(token: unknown, options: Clock = {}): Promise<InvitationPreview | null> {
  if (!isInvitationToken(token)) return null;
  const now = options.now ?? new Date();

  const invitation = await db().invitation.findUnique({
    where: { tokenHash: hashInvitationToken(token) },
    select: {
      email: true,
      role: true,
      status: true,
      expiresAt: true,
      organization: { select: { name: true, deletedAt: true } },
      invitedBy: { select: { user: { select: { name: true } } } },
    },
  });
  if (
    !invitation ||
    invitation.status !== "PENDING" ||
    invitation.expiresAt <= now ||
    invitation.organization.deletedAt !== null
  ) {
    return null;
  }

  return {
    organizationName: invitation.organization.name,
    role: invitation.role,
    inviterName: invitation.invitedBy.user.name,
    emailHint: maskEmail(invitation.email),
    expiresAt: invitation.expiresAt,
  };
}

/** The invited address, for comparing with the signed-in user. Null if the invitation is not live. */
export async function invitedEmailFor(token: unknown, options: Clock = {}): Promise<string | null> {
  if (!isInvitationToken(token)) return null;
  const now = options.now ?? new Date();
  const invitation = await db().invitation.findUnique({
    where: { tokenHash: hashInvitationToken(token) },
    select: { email: true, status: true, expiresAt: true, organization: { select: { deletedAt: true } } },
  });
  if (!invitation || invitation.status !== "PENDING" || invitation.expiresAt <= now) return null;
  return invitation.organization.deletedAt === null ? invitation.email : null;
}

type AcceptResult =
  | { ok: true; organizationSlug: string; outcome: AcceptanceOutcome }
  | { ok: false; error: "invalid" | "email_mismatch" | "email_not_verified" };

/**
 * Accepts an invitation on behalf of a signed-in user.
 *
 * `userId` must come from the verified session. The organization, the role
 * and the invited address all come from the invitation row; the caller
 * supplies none of them.
 *
 * Everything happens in one transaction, under the organization lock and the
 * address lock, and the status change is conditional
 * (`... WHERE status = 'PENDING' AND expires_at > now`), so however many
 * requests present the same token at once, exactly one of them joins.
 */
export async function acceptInvitation(
  token: unknown,
  userId: string,
  options: Clock = {},
): Promise<{ organizationSlug: string; outcome: AcceptanceOutcome }> {
  if (!isInvitationToken(token)) throw notFound("invitation_invalid");
  const now = options.now ?? new Date();
  const tokenHash = hashInvitationToken(token);

  // Failures that must also record something (a stale invitation being
  // closed) are returned rather than thrown, so the transaction commits.
  const result = await db().$transaction(
    async (tx): Promise<AcceptResult> => {
      const found = await tx.invitation.findUnique({
        where: { tokenHash },
        select: { id: true, organizationId: true, email: true },
      });
      if (!found) return { ok: false, error: "invalid" };

      // Same lock as every membership change in this organization.
      const organization = await lockLiveOrganization(tx, found.organizationId);
      if (!organization) return { ok: false, error: "invalid" };
      await lockInvitationSlot(tx, found.organizationId, found.email);

      // Re-read now that nothing else can touch it. The hash is part of the
      // lookup: if the invitation was resent while we waited, this token is
      // no longer the current one.
      const invitation = await tx.invitation.findFirst({
        where: { id: found.id, tokenHash },
        select: {
          id: true,
          organizationId: true,
          email: true,
          role: true,
          status: true,
          expiresAt: true,
          invitedByMemberId: true,
        },
      });
      if (!invitation || invitation.status !== "PENDING") return { ok: false, error: "invalid" };
      if (invitation.expiresAt <= now) {
        await expireStale(tx, invitation.organizationId, invitation.email, now);
        return { ok: false, error: "invalid" };
      }

      // The account, as the database has it now.
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, emailVerified: true },
      });
      if (!user) return { ok: false, error: "invalid" };
      if (!user.emailVerified) return { ok: false, error: "email_not_verified" };
      if (normalizeEmail(user.email) !== invitation.email) return { ok: false, error: "email_mismatch" };

      const close = async (
        reason: "inviter_not_authorized" | "member_suspended",
      ): Promise<AcceptResult> => {
        await tx.invitation.update({
          where: { id: invitation.id },
          data: { status: "REVOKED", respondedAt: now },
        });
        await recordActivity(tx, {
          organizationId: invitation.organizationId,
          actorMemberId: null,
          action: "invitation.revoked",
          entityType: "invitation",
          entityId: invitation.id,
          metadata: { reason },
        });
        return { ok: false, error: "invalid" };
      };

      // The inviter's authority is judged again, now. An invitation is only
      // as good as the standing of whoever issued it: if they were demoted,
      // suspended or removed since, it no longer grants anything.
      const inviter = await tx.organizationMember.findUnique({
        where: {
          organizationId_id: { organizationId: invitation.organizationId, id: invitation.invitedByMemberId },
        },
        select: { role: true, status: true },
      });
      if (!inviter || inviter.status !== "ACTIVE" || !canInviteAs(inviter.role, invitation.role)) {
        return close("inviter_not_authorized");
      }

      const membership = await tx.organizationMember.findUnique({
        where: { organizationId_userId: { organizationId: invitation.organizationId, userId: user.id } },
        select: { id: true, role: true, status: true },
      });
      // A suspension is an administrator's decision. An invitation issued
      // earlier does not undo it.
      if (membership?.status === "SUSPENDED") return close("member_suspended");

      // The atomic step. Only a row that is still pending and unexpired
      // changes; if anything else got here first, zero rows match.
      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, tokenHash, status: "PENDING", expiresAt: { gt: now } },
        data: { status: "ACCEPTED", acceptedByUserId: user.id, respondedAt: now },
      });
      if (claimed.count !== 1) return { ok: false, error: "invalid" };

      let memberId: string;
      let role: Role;
      let outcome: AcceptanceOutcome;
      if (membership?.status === "ACTIVE") {
        // Already a member: the invitation is used up, and their role stays
        // exactly as it is. An invitation never changes an existing role.
        memberId = membership.id;
        role = membership.role;
        outcome = "already_member";
      } else if (membership) {
        // Previously removed: back in, with the role on the invitation, not
        // whatever they held before.
        await tx.organizationMember.update({
          where: { id: membership.id },
          data: { status: "ACTIVE", role: invitation.role, removedAt: null, joinedAt: now },
        });
        memberId = membership.id;
        role = invitation.role;
        outcome = "reactivated";
        // The same membership row comes back to life. Nothing addressed to its previous life comes with it.
        // (Removal already cleared it; this keeps the guarantee where the membership begins as well.)
        await purgeNotifications(tx, invitation.organizationId, membership.id);
      } else {
        const created = await tx.organizationMember.create({
          data: {
            organizationId: invitation.organizationId,
            userId: user.id,
            role: invitation.role,
            status: "ACTIVE",
            joinedAt: now,
          },
          select: { id: true },
        });
        memberId = created.id;
        role = invitation.role;
        outcome = "joined";
      }

      await recordActivity(tx, {
        organizationId: invitation.organizationId,
        actorMemberId: memberId,
        action: "invitation.accepted",
        entityType: "invitation",
        entityId: invitation.id,
        metadata: { role, outcome },
      });
      if (outcome !== "already_member") {
        // Whoever sent the invitation learns it was taken up, if they may still manage invitations.
        await notify(tx, {
          organizationId: invitation.organizationId,
          actorMemberId: memberId,
          type: "INVITATION_ACCEPTED",
          entityId: invitation.id,
          recipients: [invitation.invitedByMemberId],
          title: `${await memberName(tx, invitation.organizationId, memberId)} accepted your invitation`,
          body: `They joined the organization as ${roleLabels[role].toLowerCase()}.`,
        });
      }
      return { ok: true, organizationSlug: organization.slug, outcome };
    },
    { maxWait: 10_000, timeout: 20_000 },
  );

  if (result.ok) return { organizationSlug: result.organizationSlug, outcome: result.outcome };
  switch (result.error) {
    case "email_mismatch":
      throw forbidden("invitation_email_mismatch");
    case "email_not_verified":
      throw forbidden("email_not_verified");
    default:
      throw notFound("invitation_invalid");
  }
}

/**
 * Declines an invitation. Possession of the token is enough: declining only
 * ever closes an invitation, it grants nothing.
 *
 * It takes the same locks, in the same order, as every other invitation
 * operation, so a decline and a simultaneous resend or revoke happen one
 * after the other: whichever is second sees what the first did.
 */
export async function declineInvitation(token: unknown, options: Clock = {}): Promise<void> {
  if (!isInvitationToken(token)) throw notFound("invitation_invalid");
  const now = options.now ?? new Date();
  const tokenHash = hashInvitationToken(token);

  const declined = await db().$transaction(async (tx) => {
    const invitation = await tx.invitation.findUnique({
      where: { tokenHash },
      select: { id: true, organizationId: true, email: true },
    });
    if (!invitation) return false;
    // An invitation to a deleted organization is already dead: same answer.
    if (!(await lockLiveOrganization(tx, invitation.organizationId))) return false;
    await lockInvitationSlot(tx, invitation.organizationId, invitation.email);

    const closed = await tx.invitation.updateMany({
      where: { id: invitation.id, tokenHash, status: "PENDING", expiresAt: { gt: now } },
      data: { status: "DECLINED", respondedAt: now },
    });
    if (closed.count !== 1) return false;

    await recordActivity(tx, {
      organizationId: invitation.organizationId,
      actorMemberId: null,
      action: "invitation.declined",
      entityType: "invitation",
      entityId: invitation.id,
      metadata: {},
    });
    return true;
  });

  if (!declined) throw notFound("invitation_invalid");
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}
