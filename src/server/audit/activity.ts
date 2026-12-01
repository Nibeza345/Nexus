import "server-only";

import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import { PROJECT_STATUSES, TASK_PRIORITIES, TASK_STATUSES } from "@/server/rbac/projects";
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
/** An exact amount as a plain decimal string ("1234.50"). Never a number. */
const money = z.string().regex(/^\d{1,10}(\.\d{2})?$/);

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
  // Projects and tasks. Ids, enum values and names of changed fields only:
  // never names, titles or descriptions, which are business content.
  "project.created": z.strictObject({ status: z.enum(PROJECT_STATUSES), leadMemberId: z.uuid() }),
  "project.updated": z.strictObject({
    fields: z.array(z.enum(["name", "description", "status", "startDate", "dueDate"])).min(1),
  }),
  "project.lead_changed": z.strictObject({ fromMemberId: z.uuid(), toMemberId: z.uuid() }),
  "project.archived": z.strictObject({}),
  "project.restored": z.strictObject({}),
  "project.member_added": z.strictObject({ memberId: z.uuid() }),
  "project.member_removed": z.strictObject({ memberId: z.uuid(), tasksUnassigned: z.number().int().min(0) }),
  "task.created": z.strictObject({
    projectId: z.uuid(),
    priority: z.enum(TASK_PRIORITIES),
    assigneeMemberId: z.uuid().nullable(),
  }),
  "task.updated": z.strictObject({
    fields: z.array(z.enum(["title", "description", "priority", "dueDate"])).min(1),
  }),
  "task.assigned": z.strictObject({ assigneeMemberId: z.uuid().nullable() }),
  "task.status_changed": z.strictObject({ from: z.enum(TASK_STATUSES), to: z.enum(TASK_STATUSES) }),
  // Departments and work profiles. A department's name is structural, like
  // an organization's, and is recorded when it is created or deleted so the
  // history stays readable after the row is gone. Job titles are not.
  "department.created": z.strictObject({ name: z.string().max(80) }),
  "department.updated": z.strictObject({ fields: z.array(z.enum(["name", "description"])).min(1) }),
  "department.manager_changed": z.strictObject({
    fromMemberId: z.uuid().nullable(),
    toMemberId: z.uuid().nullable(),
    reason: z.enum(["assigned", "member_suspended", "member_removed", "member_left", "department_archived"]),
  }),
  "department.archived": z.strictObject({}),
  "department.restored": z.strictObject({}),
  "department.deleted": z.strictObject({ name: z.string().max(80) }),
  // Finance. Ids, invoice numbers, currencies, amounts and enum values: the
  // facts of a financial event. Never a client's name or contact details,
  // a line description, a note, a reference, or a reason typed by a person.
  "client.created": z.strictObject({}),
  "client.updated": z.strictObject({
    fields: z.array(z.enum(["name", "companyName", "email", "phone", "billingAddress", "notes"])).min(1),
  }),
  "client.archived": z.strictObject({}),
  "client.restored": z.strictObject({}),
  "invoice.created": z.strictObject({ clientId: z.uuid(), currency: z.string().length(3) }),
  "invoice.updated": z.strictObject({ clientId: z.uuid(), lines: z.number().int().min(0) }),
  "invoice.deleted": z.strictObject({}),
  "invoice.issued": z.strictObject({ number: z.string().max(40), currency: z.string().length(3), total: money }),
  "invoice.voided": z.strictObject({ number: z.string().max(40) }),
  "payment.recorded": z.strictObject({
    invoiceId: z.uuid(),
    currency: z.string().length(3),
    amount: money,
    method: z.enum(["BANK_TRANSFER", "CASH", "CARD", "MOBILE_MONEY", "CHEQUE", "OTHER"]),
  }),
  "payment.reversed": z.strictObject({ invoiceId: z.uuid(), currency: z.string().length(3), amount: money }),
  "expense.created": z.strictObject({ currency: z.string().length(3), amount: money, categoryId: z.uuid() }),
  "expense.updated": z.strictObject({ currency: z.string().length(3), amount: money, categoryId: z.uuid() }),
  "expense.deleted": z.strictObject({}),
  "expense.submitted": z.strictObject({ currency: z.string().length(3), amount: money }),
  "expense.reopened": z.strictObject({}),
  "expense.approved": z.strictObject({ submittedByMemberId: z.uuid(), currency: z.string().length(3), amount: money }),
  "expense.rejected": z.strictObject({ submittedByMemberId: z.uuid() }),
  "expense.paid": z.strictObject({ currency: z.string().length(3), amount: money }),
  "expense_category.created": z.strictObject({ name: z.string().max(80) }),
  "expense_category.updated": z.strictObject({ name: z.string().max(80) }),
  "expense_category.archived": z.strictObject({}),
  "expense_category.restored": z.strictObject({}),
  "employee.profile_updated": z.strictObject({ fields: z.array(z.enum(["jobTitle"])).min(1) }),
  "employee.department_changed": z.strictObject({
    fromDepartmentId: z.uuid().nullable(),
    toDepartmentId: z.uuid().nullable(),
    reason: z.enum(["assigned", "member_removed", "member_left"]),
  }),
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
  entityType:
    | "organization"
    | "member"
    | "invitation"
    | "project"
    | "task"
    | "department"
    | "client"
    | "invoice"
    | "payment"
    | "expense"
    | "expense_category";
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
