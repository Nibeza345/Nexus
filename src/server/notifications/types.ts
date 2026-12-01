import { z } from "zod";

import type { Permission } from "@/server/rbac/permissions";

/**
 * What NEXUS notifies people about. Pure: no database.
 *
 * A notification is a personal message to one member, about one record, at
 * the moment something happened to it that concerns them. It is not the
 * activity log: most events notify nobody, and no event notifies everybody.
 *
 * The taxonomy, and who is told
 * -----------------------------
 *  PROJECT_MEMBER_ADDED    the member who was added to the project
 *  PROJECT_STATUS_CHANGED  the project's members
 *  TASK_ASSIGNED           the member the task was assigned to
 *  TASK_STATUS_CHANGED     the task's assignee
 *  EXPENSE_SUBMITTED       members who may review expenses (expenses:review)
 *  EXPENSE_APPROVED        the member who filed the expense
 *  EXPENSE_REJECTED        the member who filed the expense
 *  EXPENSE_PAID            the member who filed the expense
 *  PAYMENT_RECORDED        the member who created the invoice (finance:view)
 *  PAYMENT_REVERSED        the member who created the invoice (finance:view)
 *  INVITATION_ACCEPTED     the member who sent the invitation (invitations:manage)
 *  ROLE_CHANGED            the member whose role changed
 *
 * Rules that apply to every type, enforced in `notify` and again by the
 * database where it can be:
 * - never the person who did it;
 * - only ACTIVE members of the organization;
 * - only members whose role, as stored at that moment, holds the permission
 *   in `requiredPermission` (so no financial notice reaches someone without
 *   finance access, even if they created the invoice before being demoted);
 * - not if the recipient has switched the category off, except ACCOUNT.
 *
 * Deliberately absent: "task overdue" (nothing in NEXUS runs on a schedule,
 * so there is no moment at which a task "becomes" overdue to notify about),
 * and "you were invited" (an invitee is not yet a member; they get an email).
 */

export const NOTIFICATION_TYPES = [
  "PROJECT_MEMBER_ADDED",
  "PROJECT_STATUS_CHANGED",
  "TASK_ASSIGNED",
  "TASK_STATUS_CHANGED",
  "EXPENSE_SUBMITTED",
  "EXPENSE_APPROVED",
  "EXPENSE_REJECTED",
  "EXPENSE_PAID",
  "PAYMENT_RECORDED",
  "PAYMENT_REVERSED",
  "INVITATION_ACCEPTED",
  "ROLE_CHANGED",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CATEGORIES = ["WORK", "EXPENSES", "FINANCE", "ACCOUNT"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Categories a member can switch off. ACCOUNT is not among them, and the database refuses it too. */
export const OPTIONAL_CATEGORIES = ["WORK", "EXPENSES", "FINANCE"] as const;
export type OptionalCategory = (typeof OPTIONAL_CATEGORIES)[number];
export const isOptionalCategory = (category: NotificationCategory): category is OptionalCategory =>
  (OPTIONAL_CATEGORIES as readonly string[]).includes(category);

export const categoryLabels: Record<NotificationCategory, string> = {
  WORK: "Projects and tasks",
  EXPENSES: "Expenses",
  FINANCE: "Invoice payments",
  ACCOUNT: "Your membership",
};

export const categoryDescriptions: Record<NotificationCategory, string> = {
  WORK: "Being added to a project, a project changing status, tasks assigned to you and changes to them.",
  EXPENSES: "Decisions on expenses you filed, and expenses waiting for your review.",
  FINANCE: "Payments recorded or reversed on invoices you created.",
  ACCOUNT: "Changes to your own role, and invitations you sent being accepted. Always on.",
};

export type NotificationEntityType = "project" | "task" | "expense" | "invoice" | "member" | "invitation";

interface TypeDefinition {
  category: NotificationCategory;
  entityType: NotificationEntityType;
  /** A permission the recipient's role must hold when the notification is created. */
  requiredPermission?: Permission;
}

export const notificationDefinitions: Record<NotificationType, TypeDefinition> = {
  PROJECT_MEMBER_ADDED: { category: "WORK", entityType: "project" },
  PROJECT_STATUS_CHANGED: { category: "WORK", entityType: "project" },
  TASK_ASSIGNED: { category: "WORK", entityType: "task" },
  TASK_STATUS_CHANGED: { category: "WORK", entityType: "task" },
  EXPENSE_SUBMITTED: { category: "EXPENSES", entityType: "expense", requiredPermission: "expenses:review" },
  EXPENSE_APPROVED: { category: "EXPENSES", entityType: "expense" },
  EXPENSE_REJECTED: { category: "EXPENSES", entityType: "expense" },
  EXPENSE_PAID: { category: "EXPENSES", entityType: "expense" },
  PAYMENT_RECORDED: { category: "FINANCE", entityType: "invoice", requiredPermission: "finance:view" },
  PAYMENT_REVERSED: { category: "FINANCE", entityType: "invoice", requiredPermission: "finance:view" },
  INVITATION_ACCEPTED: { category: "ACCOUNT", entityType: "invitation", requiredPermission: "invitations:manage" },
  ROLE_CHANGED: { category: "ACCOUNT", entityType: "member" },
};

export const categoryOf = (type: NotificationType): NotificationCategory => notificationDefinitions[type].category;

/**
 * Metadata is not free-form: each type declares exactly what it may carry,
 * and that is only what is needed to build a link. Unknown keys are refused.
 */
const none = z.strictObject({});
const inProject = z.strictObject({ projectId: z.uuid() });

const metadataSchemas: Record<NotificationType, z.ZodType<Record<string, string>>> = {
  PROJECT_MEMBER_ADDED: none,
  PROJECT_STATUS_CHANGED: none,
  TASK_ASSIGNED: inProject,
  TASK_STATUS_CHANGED: inProject,
  EXPENSE_SUBMITTED: none,
  EXPENSE_APPROVED: none,
  EXPENSE_REJECTED: none,
  EXPENSE_PAID: none,
  PAYMENT_RECORDED: none,
  PAYMENT_REVERSED: none,
  INVITATION_ACCEPTED: none,
  ROLE_CHANGED: none,
};

export function parseNotificationMetadata(type: NotificationType, metadata: unknown): Record<string, string> {
  return metadataSchemas[type].parse(metadata ?? {});
}

/** Reads stored metadata back. Anything unexpected is treated as empty rather than trusted. */
export function readNotificationMetadata(type: NotificationType, metadata: unknown): Record<string, string> {
  const parsed = metadataSchemas[type].safeParse(metadata);
  return parsed.success ? parsed.data : {};
}

export const TITLE_MAX = 200;
export const BODY_MAX = 500;

/** Collapses whitespace, drops control characters and bounds the length, ending in an ellipsis when cut. */
export function clip(text: string, max: number): string {
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** A name quoted inside a sentence, shortened so the sentence around it survives. */
export const quoted = (name: string, max = 120): string => `“${clip(name, max)}”`;

/**
 * What is shown in place of a notification whose record the recipient can no
 * longer open (removed from the project, demoted, the record gone). The
 * original text is not shown: it described something they may no longer see.
 */
export const unavailableText: Record<NotificationEntityType, string> = {
  project: "A notification about a project you can no longer open.",
  task: "A notification about a task you can no longer open.",
  expense: "A notification about an expense you can no longer open.",
  invoice: "A notification about an invoice you can no longer open.",
  invitation: "A notification about an invitation you can no longer manage.",
  member: "A notification about your membership.",
};
