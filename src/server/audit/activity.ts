import "server-only";

import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { ROLES } from "@/server/rbac/roles";

/**
 * The append-only audit trail.
 *
 * Metadata is not free-form. Every action has a strict schema, so an entry
 * can only contain the fields declared here: IDs, role names, and the names
 * of changed settings. Unknown keys are rejected rather than dropped, which
 * turns "someone logged the request body" into a failing test instead of a
 * leaked secret. A second, independent check refuses any key that looks like
 * a credential, in case a schema is ever written carelessly.
 *
 * The table itself rejects UPDATE, DELETE and TRUNCATE (database triggers),
 * so this module only ever inserts.
 */
const role = z.enum(ROLES);

const metadataSchemas = {
  "organization.created": z.strictObject({ name: z.string().max(200), slug: z.string().max(48) }),
  "organization.updated": z.strictObject({
    fields: z.array(z.enum(["name", "brandColor", "currency", "timezone"])).min(1),
  }),
  "organization.deleted": z.strictObject({ pendingInvitationsRevoked: z.number().int().min(0) }),
  "member.role_changed": z.strictObject({ from: role, to: role }),
  "member.suspended": z.strictObject({ role }),
  "member.reactivated": z.strictObject({ role }),
  "member.removed": z.strictObject({ role }),
  "member.left": z.strictObject({ role }),
  "ownership.transferred": z.strictObject({
    previousOwnerMemberId: z.uuid(),
    previousOwnerNewRole: role,
    newOwnerPreviousRole: role,
  }),
  // Invitations. The entity is the invitation row; its email, token and
  // token hash are never copied into the trail.
  "invitation.created": z.strictObject({ role }),
  "invitation.resent": z.strictObject({ role, sendCount: z.number().int().min(2).max(5) }),
  "invitation.revoked": z.strictObject({
    reason: z.enum(["revoked_by_member", "inviter_not_authorized", "member_suspended"]),
  }),
  "invitation.accepted": z.strictObject({
    role,
    outcome: z.enum(["joined", "reactivated", "already_member"]),
  }),
  "invitation.declined": z.strictObject({}),
  "invitation.expired": z.strictObject({}),
} as const;

export type ActivityAction = keyof typeof metadataSchemas;
export type ActivityMetadata<A extends ActivityAction> = z.input<(typeof metadataSchemas)[A]>;

export const activityActions = Object.keys(metadataSchemas) as ActivityAction[];

/** Key names that must never appear anywhere in an audit entry. */
const FORBIDDEN_KEY = /pass(word)?|secret|token|hash|cookie|authorization|session|credential|otp/i;

function assertNoSensitiveKeys(value: unknown, path = "metadata"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveKeys(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEY.test(key)) {
      throw new Error(`Refusing to write sensitive key "${path}.${key}" to the activity log.`);
    }
    assertNoSensitiveKeys(child, `${path}.${key}`);
  }
}

/** Validates metadata for an action. Exported for tests. */
export function parseActivityMetadata<A extends ActivityAction>(
  action: A,
  metadata: unknown,
): Prisma.InputJsonObject {
  assertNoSensitiveKeys(metadata);
  return metadataSchemas[action].parse(metadata) as Prisma.InputJsonObject;
}

export interface ActivityEntry<A extends ActivityAction> {
  organizationId: string;
  /** The member who acted. Null only for actions taken by the system. */
  actorMemberId: string | null;
  action: A;
  entityType: "organization" | "member" | "invitation";
  entityId: string;
  metadata: ActivityMetadata<A>;
}

/**
 * Appends one entry, inside the caller's transaction so the record and the
 * change it describes commit or roll back together.
 */
export async function recordActivity<A extends ActivityAction>(
  tx: Prisma.TransactionClient,
  entry: ActivityEntry<A>,
): Promise<void> {
  await tx.activityLog.create({
    data: {
      organizationId: entry.organizationId,
      actorMemberId: entry.actorMemberId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      metadata: parseActivityMetadata(entry.action, entry.metadata),
    },
  });
}
