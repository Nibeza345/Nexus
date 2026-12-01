import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { can } from "@/server/rbac/permissions";

import {
  BODY_MAX,
  clip,
  isOptionalCategory,
  notificationDefinitions,
  parseNotificationMetadata,
  TITLE_MAX,
  type NotificationType,
} from "./types";

/**
 * Creating notifications.
 *
 * `notify` is called by a service inside the transaction that makes the
 * change, right after the audit entry, so a notification exists exactly when
 * the change it reports does: both commit or neither. There is no queue and
 * no second step that could fail on its own.
 *
 * Because it runs inside a business transaction it is written not to fail
 * for reasons of its own: text is clipped to the column limits rather than
 * rejected, and someone who should not be told is skipped rather than raised
 * about. What remains (the database being unreachable) would fail the
 * business change anyway.
 *
 * Who is actually told is decided here, from the database as it is inside
 * the transaction, not by the caller:
 *   - never the actor;
 *   - only ACTIVE members of this organization (an id from elsewhere, or of
 *     a suspended or removed member, matches nothing);
 *   - only members whose current role holds the type's required permission;
 *   - not members who switched the category off.
 *
 * Duplicates. The insert is `ON CONFLICT` on the partial unique index over
 * (organization, recipient, type, record) WHERE unread. A second event of
 * the same kind about the same record, a retried request or two concurrent
 * ones, refresh the one unread notification instead of adding more. Once it
 * has been read, the next event creates a new one.
 */

/** No single event notifies more people than this. */
export const MAX_RECIPIENTS = 100;

export interface NotifyInput {
  organizationId: string;
  /** Who did it. They are never notified. Null for the system. */
  actorMemberId: string | null;
  type: NotificationType;
  /** The record it is about. Its kind follows from the type. */
  entityId: string;
  /** Member ids to consider. Nulls, duplicates and the actor are ignored. */
  recipients: readonly (string | null | undefined)[];
  title: string;
  body?: string | null;
  metadata?: Record<string, string>;
}

/** Returns how many members were notified (a new notification, or their unread one refreshed). */
export async function notify(tx: Prisma.TransactionClient, input: NotifyInput): Promise<number> {
  const definition = notificationDefinitions[input.type];
  const metadata = parseNotificationMetadata(input.type, input.metadata);

  const candidates = [...new Set(input.recipients.filter((id): id is string => typeof id === "string" && id !== input.actorMemberId))].slice(0, MAX_RECIPIENTS);
  if (candidates.length === 0) return 0;

  const members = await tx.organizationMember.findMany({
    where: { organizationId: input.organizationId, id: { in: candidates }, status: "ACTIVE" },
    select: { id: true, role: true },
  });
  const permission = definition.requiredPermission;
  let ids = members.filter((member) => permission === undefined || can(member.role, permission)).map((member) => member.id);
  if (ids.length === 0) return 0;

  if (isOptionalCategory(definition.category)) {
    const off = await tx.notificationPreference.findMany({
      where: { organizationId: input.organizationId, memberId: { in: ids }, category: definition.category, enabled: false },
      select: { memberId: true },
    });
    const muted = new Set(off.map((row) => row.memberId));
    ids = ids.filter((id) => !muted.has(id));
    if (ids.length === 0) return 0;
  }

  const title = clip(input.title, TITLE_MAX);
  const body = input.body ? clip(input.body, BODY_MAX) : null;

  return tx.$executeRaw`
    INSERT INTO notifications
      (id, organization_id, recipient_member_id, actor_member_id, type, title, body, entity_type, entity_id, metadata, created_at)
    SELECT gen_random_uuid(), ${input.organizationId}::uuid, recipient, ${input.actorMemberId}::uuid, ${input.type}::notification_type,
           ${title}, ${body}, ${definition.entityType}, ${input.entityId}::uuid, ${JSON.stringify(metadata)}::jsonb, clock_timestamp()
      FROM unnest(${ids}::uuid[]) AS recipient
    ON CONFLICT (organization_id, recipient_member_id, type, entity_id) WHERE read_at IS NULL
    DO UPDATE SET title = EXCLUDED.title,
                  body = EXCLUDED.body,
                  metadata = EXCLUDED.metadata,
                  actor_member_id = EXCLUDED.actor_member_id,
                  created_at = EXCLUDED.created_at`;
}

/**
 * Removes everything notification-related that belongs to a member, when
 * their membership ends. A membership row is reused if the person is invited
 * back, so without this they would return to the messages of a membership
 * that was over: about projects they are no longer on, in a role they no
 * longer hold. They start again with nothing, and with default preferences.
 */
export async function purgeNotifications(tx: Prisma.TransactionClient, organizationId: string, memberId: string): Promise<void> {
  await tx.notification.deleteMany({ where: { organizationId, recipientMemberId: memberId } });
  await tx.notificationPreference.deleteMany({ where: { organizationId, memberId } });
}

/** The display name of a member of this organization, for use in a notification's text. */
export async function memberName(tx: Prisma.TransactionClient, organizationId: string, memberId: string): Promise<string> {
  const member = await tx.organizationMember.findUnique({
    where: { organizationId_id: { organizationId, id: memberId } },
    select: { user: { select: { name: true } } },
  });
  return member?.user.name ?? "Someone";
}
