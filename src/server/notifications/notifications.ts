import "server-only";

import { db } from "@/server/db/client";
import { invalid, notFound } from "@/server/errors";
import { isUuid, visibleProjects } from "@/server/projects/access";
import { can } from "@/server/rbac/permissions";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import {
  categoryOf,
  NOTIFICATION_CATEGORIES,
  OPTIONAL_CATEGORIES,
  readNotificationMetadata,
  unavailableText,
  type NotificationCategory,
  type NotificationEntityType,
  type NotificationType,
  type OptionalCategory,
} from "./types";

/**
 * A member's own notifications: reading them, marking them read, and their
 * preferences.
 *
 * Every function here is about exactly one person: the member in the
 * verified TenantContext. There is no parameter through which another
 * member, or another organization, could be named. Each query filters by
 * (organization, recipient) taken from the context, so a notification id
 * that belongs to someone else, or to another organization, matches nothing
 * and is reported as not found, the same as an id that does not exist.
 *
 * Writes are single statements guarded by the recipient's membership being
 * ACTIVE at that moment, read from the database, not from the context. They
 * do not take the organization lock: marking one's own messages read changes
 * nothing that another transaction's decision depends on.
 *
 * What a notification shows is checked against what the recipient may open
 * NOW. A notification was written when they had access to its record; if
 * they have since lost it (removed from the project, demoted, the record
 * gone), its stored text is not returned at all: a neutral sentence takes
 * its place and there is no link.
 */

export const NOTIFICATION_PAGE_SIZE = 20;

export interface NotificationItem {
  id: string;
  type: NotificationType;
  category: NotificationCategory;
  title: string;
  body: string | null;
  createdAt: Date;
  read: boolean;
  /** Where it leads, relative to the organization (`/projects/…`). Null when there is nowhere the viewer may go. */
  path: string | null;
  /** False when the record is no longer open to the viewer and the text was withheld. */
  available: boolean;
}

export interface NotificationPage {
  items: NotificationItem[];
  /** Notifications matching the filter. */
  total: number;
  /** All of the viewer's unread notifications, whatever the filter. */
  unread: number;
  page: number;
  pageCount: number;
  pageSize: number;
}

const mine = (context: TenantContext) => ({ organizationId: context.organization.id, recipientMemberId: context.membership.id });

/** The number on the bell. One indexed count, scoped to the viewer. */
export async function countUnread(context: TenantContext): Promise<number> {
  assertTenantContext(context);
  return db().notification.count({ where: { ...mine(context), readAt: null } });
}

type Row = { id: string; type: NotificationType; entityType: string; entityId: string; metadata: unknown };

/**
 * For a page of notifications: where each leads, or null if the viewer may
 * not open its record now. One query per kind of record on the page, each
 * using the same filter the record's own page uses.
 */
async function resolveTargets(context: TenantContext, rows: Row[]): Promise<Map<string, string | null>> {
  const organizationId = context.organization.id;
  const self = context.membership.id;
  const ids = (kind: NotificationEntityType) => [...new Set(rows.filter((row) => row.entityType === kind).map((row) => row.entityId))];
  const projectIdOf = (row: Row) => (row.entityType === "task" ? readNotificationMetadata(row.type, row.metadata).projectId : row.entityId);
  const projectIds = [...new Set(rows.filter((row) => row.entityType === "project" || row.entityType === "task").map(projectIdOf))].filter(isUuid);
  const taskIds = ids("task");
  const expenseIds = ids("expense");
  const invoiceIds = ids("invoice");

  const [projects, tasks, expenses, invoices] = await Promise.all([
    projectIds.length
      ? db().project.findMany({
          where: { ...visibleProjects(organizationId, { memberId: self, role: context.role }), id: { in: projectIds } },
          select: { id: true },
        })
      : [],
    taskIds.length ? db().task.findMany({ where: { organizationId, id: { in: taskIds } }, select: { id: true, projectId: true } }) : [],
    expenseIds.length
      ? db().expense.findMany({
          where: { organizationId, id: { in: expenseIds }, ...(can(context.role, "expenses:view_all") ? {} : { submittedByMemberId: self }) },
          select: { id: true },
        })
      : [],
    invoiceIds.length && can(context.role, "finance:view") ? db().invoice.findMany({ where: { organizationId, id: { in: invoiceIds } }, select: { id: true } }) : [],
  ]);
  const visibleProject = new Set(projects.map((project) => project.id));
  const taskProject = new Map(tasks.map((task) => [task.id, task.projectId]));
  const visibleExpense = new Set(expenses.map((expense) => expense.id));
  const visibleInvoice = new Set(invoices.map((invoice) => invoice.id));

  const targets = new Map<string, string | null>();
  for (const row of rows) {
    let path: string | null = null;
    switch (row.entityType as NotificationEntityType) {
      case "project":
        if (visibleProject.has(row.entityId)) path = `/projects/${row.entityId}`;
        break;
      case "task": {
        // The project the task is in now, which must be one the viewer can see.
        const projectId = taskProject.get(row.entityId);
        if (projectId && visibleProject.has(projectId)) path = `/projects/${projectId}/tasks/${row.entityId}`;
        break;
      }
      case "expense":
        if (visibleExpense.has(row.entityId)) path = `/finance/expenses/${row.entityId}`;
        break;
      case "invoice":
        if (visibleInvoice.has(row.entityId)) path = `/finance/invoices/${row.entityId}`;
        break;
      case "invitation":
        if (can(context.role, "invitations:manage")) path = "/members";
        break;
      case "member":
        // Only ever about the recipient themselves.
        if (row.entityId === self) path = `/employees/${self}`;
        break;
    }
    targets.set(row.id, path);
  }
  return targets;
}

export async function listNotifications(context: TenantContext, filter: { unreadOnly?: boolean; page?: number } = {}): Promise<NotificationPage> {
  assertTenantContext(context);
  const where = { ...mine(context), ...(filter.unreadOnly ? { readAt: null } : {}) };

  const [total, unread] = await Promise.all([db().notification.count({ where }), countUnread(context)]);
  const pageCount = Math.max(1, Math.ceil(total / NOTIFICATION_PAGE_SIZE));
  const wanted = typeof filter.page === "number" && Number.isInteger(filter.page) && filter.page > 0 ? filter.page : 1;
  const page = Math.min(wanted, pageCount);

  const rows = await db().notification.findMany({
    where,
    select: { id: true, type: true, title: true, body: true, entityType: true, entityId: true, metadata: true, readAt: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * NOTIFICATION_PAGE_SIZE,
    take: NOTIFICATION_PAGE_SIZE,
  });
  const targets = await resolveTargets(context, rows);

  return {
    items: rows.map((row): NotificationItem => {
      const path = targets.get(row.id) ?? null;
      const available = path !== null;
      return {
        id: row.id,
        type: row.type,
        category: categoryOf(row.type),
        // The stored text describes a record. Without access to the record, it is not shown.
        title: available ? row.title : unavailableText[row.entityType as NotificationEntityType],
        body: available ? row.body : null,
        createdAt: row.createdAt,
        read: row.readAt !== null,
        path,
        available,
      };
    }),
    total,
    unread,
    page,
    pageCount,
    pageSize: NOTIFICATION_PAGE_SIZE,
  };
}

/** The viewer's notification with this id, or not found: for someone else's, another organization's, or none at all. */
async function loadMine(context: TenantContext, notificationId: unknown) {
  if (!isUuid(notificationId)) throw notFound("notification_not_found");
  const row = await db().notification.findFirst({
    where: { ...mine(context), id: notificationId },
    select: { id: true, type: true, entityType: true, entityId: true, metadata: true, readAt: true },
  });
  if (!row) throw notFound("notification_not_found");
  return row;
}

/** Marks one of the viewer's notifications read. Already read is not an error: the request is satisfied. */
export async function markNotificationRead(context: TenantContext, notificationId: string): Promise<void> {
  assertTenantContext(context);
  const row = await loadMine(context, notificationId);
  if (row.readAt !== null) return;
  await markRead(context, row.id);
}

/**
 * The one statement that marks notifications read: the viewer's own, in this
 * organization, while their membership is ACTIVE. The id alone is never the
 * condition.
 *
 * The time is the database's, the clock that stamped `created_at`. Taking it
 * from the application could put "read" a moment before "created" when the
 * two clocks differ, which the table rightly refuses.
 */
function markRead(context: TenantContext, notificationId: string | null): Promise<number> {
  const { organizationId, recipientMemberId } = mine(context);
  return db().$executeRaw`
    UPDATE notifications n
       SET read_at = GREATEST(clock_timestamp(), n.created_at)
     WHERE n.organization_id = ${organizationId}::uuid
       AND n.recipient_member_id = ${recipientMemberId}::uuid
       AND n.read_at IS NULL
       AND (${notificationId}::uuid IS NULL OR n.id = ${notificationId}::uuid)
       AND EXISTS (SELECT 1 FROM organization_members m
                    WHERE m.organization_id = n.organization_id AND m.id = n.recipient_member_id AND m.status = 'ACTIVE')`;
}

/** Marks every unread notification of the viewer read. Returns how many changed. */
export async function markAllNotificationsRead(context: TenantContext): Promise<number> {
  assertTenantContext(context);
  return markRead(context, null);
}

/**
 * Marks a notification read and says where it leads, for "open". Null when
 * its record is no longer open to the viewer: there is nowhere to send them.
 */
export async function openNotification(context: TenantContext, notificationId: string): Promise<string | null> {
  assertTenantContext(context);
  const row = await loadMine(context, notificationId);
  await markNotificationRead(context, row.id);
  return (await resolveTargets(context, [row])).get(row.id) ?? null;
}

// ---------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------

export interface NotificationPreferenceItem {
  category: NotificationCategory;
  enabled: boolean;
  /** Cannot be switched off. */
  mandatory: boolean;
}

/** The viewer's preferences in this organization. A category without a stored choice is on. */
export async function getNotificationPreferences(context: TenantContext): Promise<NotificationPreferenceItem[]> {
  assertTenantContext(context);
  const rows = await db().notificationPreference.findMany({
    where: { organizationId: context.organization.id, memberId: context.membership.id },
    select: { category: true, enabled: true },
  });
  return NOTIFICATION_CATEGORIES.map((category) => {
    const mandatory = !(OPTIONAL_CATEGORIES as readonly string[]).includes(category);
    return { category, mandatory, enabled: mandatory ? true : (rows.find((row) => row.category === category)?.enabled ?? true) };
  });
}

/**
 * Stores the viewer's choice for each optional category, for this
 * organization only. There is no input for a member or an organization, and
 * none for the mandatory category. It affects notifications created from now
 * on; those already delivered stay.
 */
export async function setNotificationPreferences(context: TenantContext, choices: Record<OptionalCategory, boolean>): Promise<void> {
  assertTenantContext(context);
  for (const category of OPTIONAL_CATEGORIES) if (typeof choices?.[category] !== "boolean") throw invalid("invalid_input");
  const organizationId = context.organization.id;
  const memberId = context.membership.id;

  await db().$transaction(async (tx) => {
    // The membership as it is now: a suspended or removed member has no preferences to set.
    const member = await tx.organizationMember.findFirst({ where: { organizationId, id: memberId, status: "ACTIVE" }, select: { id: true } });
    if (!member) throw notFound("member_not_found");
    for (const category of OPTIONAL_CATEGORIES) {
      await tx.notificationPreference.upsert({
        where: { organizationId_memberId_category: { organizationId, memberId, category } },
        create: { organizationId, memberId, category, enabled: choices[category] },
        update: { enabled: choices[category] },
      });
    }
  });
}
