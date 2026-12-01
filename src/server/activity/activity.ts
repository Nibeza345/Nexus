import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { addDays, isDay, startOfDay } from "@/server/analytics/range";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { isUuid, visibleProjects } from "@/server/projects/access";
import { can } from "@/server/rbac/permissions";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import {
  ACTIVITY_CATEGORIES,
  ACTIVITY_ENTITY_TYPES,
  actionsInCategory,
  actionsMatching,
  activityDefinitions,
  activityEntityLabels,
  describeActivity,
  isActivityAction,
  referencedMemberIds,
  type ActivityCategory,
  type ActivityEntityType,
} from "./describe";

/**
 * The activity timeline: the append-only audit trail, read.
 *
 * This module only reads. It has no function that inserts, updates or
 * deletes an entry, and the table itself rejects UPDATE, DELETE and TRUNCATE.
 *
 * Who sees which entries
 * ----------------------
 * An entry is shown only to someone who could already see the record it is
 * about. The rule is part of the query (count and page alike), so nothing
 * about a hidden entry leaks through a total, a page count, a filter or a
 * search.
 *
 *                                        OWNER  ADMIN  MANAGER            EMPLOYEE
 *  Organization, members, invitations,   yes    yes    no                 no
 *    work profiles, departments
 *  Projects and their tasks              all    all    projects they are  projects they
 *                                                      on                 are on
 *  Clients, invoices, payments,          yes    yes    yes                no
 *    expense categories
 *  Expenses                              all    all    all                their own
 *
 * - Owners and admins hold `activity:view_all`: the whole trail.
 * - Project and task entries follow `visibleProjects`, the project list's
 *   own filter (archived projects included: they can still be opened).
 * - Finance entries follow `finance:view`; expense entries follow
 *   `expenses:view_all`, and otherwise are limited to expenses the viewer
 *   filed (or events the viewer performed, which covers a draft they have
 *   since deleted).
 * - Administration is for owners and admins only: those entries are about
 *   people, including suspended and removed ones a manager cannot see.
 *
 * Seeing an entry grants nothing. A link to the record is given only where
 * the viewer may open it, and the record's page decides again.
 *
 * People. An actor or a person named in an entry is shown by name only if
 * the viewer may see them in the directory now: active members for everyone,
 * anyone for those with `members:view_inactive`. Otherwise the entry says
 * "a former member". Nothing about a removed person is restored by reading
 * the history.
 *
 * What a record is called today is shown beside the sentence, labelled as
 * current, never inside it: see describe.ts.
 */

export const ACTIVITY_PAGE_SIZE = 25;

export interface ActivityFilter {
  category?: ActivityCategory;
  entityType?: ActivityEntityType;
  /** A member id, or "me". */
  actor?: string;
  /** Inclusive UTC days (YYYY-MM-DD). */
  from?: string;
  to?: string;
  search?: string;
  page?: number;
}

export interface ActivityItem {
  id: string;
  action: string;
  /** A short name for the kind of event. */
  label: string;
  category: ActivityCategory | null;
  createdAt: Date;
  actor: { name: string; kind: "member" | "former" | "system"; isSelf: boolean };
  /** What happened, from the entry's own metadata. */
  summary: string;
  /** The record the entry is about, as it is today. Null when there is nothing the viewer may open. */
  target: { kind: string; currentName: string | null; path: string | null } | null;
}

export interface ActivityPage {
  items: ActivityItem[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  /** Whether the viewer sees the whole organization's trail or only what concerns records they can open. */
  scope: "all" | "own";
}

type Row = {
  id: string;
  actor_member_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: unknown;
  created_at: Date;
};

/** The most projects a non-administrator's visibility is expanded to. */
const PROJECT_LIMIT = 5000;

/** The part of the WHERE clause that says which entries this viewer may see. */
async function visibility(context: TenantContext): Promise<Prisma.Sql> {
  if (can(context.role, "activity:view_all")) return Prisma.sql`TRUE`;

  const organizationId = context.organization.id;
  const self = context.membership.id;
  const projects = await db().project.findMany({
    where: visibleProjects(organizationId, { memberId: self, role: context.role }),
    select: { id: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PROJECT_LIMIT,
  });
  const projectIds = projects.map((project) => project.id);
  const finance = can(context.role, "finance:view");
  const allExpenses = can(context.role, "expenses:view_all");

  return Prisma.sql`(
       (a.entity_type = 'project' AND a.entity_id = ANY(${projectIds}::uuid[]))
    OR (a.entity_type = 'task' AND EXISTS (
          SELECT 1 FROM tasks t
           WHERE t.organization_id = a.organization_id AND t.id = a.entity_id AND t.project_id = ANY(${projectIds}::uuid[])))
    OR (${finance}::boolean AND a.entity_type IN ('client', 'invoice', 'payment', 'expense_category'))
    OR (a.entity_type = 'expense' AND (
          ${allExpenses}::boolean
          OR a.actor_member_id = ${self}::uuid
          OR EXISTS (SELECT 1 FROM expenses e
                      WHERE e.organization_id = a.organization_id AND e.id = a.entity_id AND e.submitted_by_member_id = ${self}::uuid)))
  )`;
}

export async function listActivity(context: TenantContext, filter: ActivityFilter = {}): Promise<ActivityPage> {
  assertTenantContext(context);
  const organizationId = context.organization.id;
  const self = context.membership.id;
  const seesAll = can(context.role, "activity:view_all");
  const seesInactive = can(context.role, "members:view_inactive");

  const conditions: Prisma.Sql[] = [Prisma.sql`a.organization_id = ${organizationId}::uuid`, await visibility(context)];

  // Every filter value is checked against a closed list, or is a bound parameter, or both.
  if (filter.category && ACTIVITY_CATEGORIES.includes(filter.category)) {
    conditions.push(Prisma.sql`a.action = ANY(${actionsInCategory(filter.category)}::text[])`);
  }
  if (filter.entityType && ACTIVITY_ENTITY_TYPES.includes(filter.entityType)) {
    conditions.push(Prisma.sql`a.entity_type = ${filter.entityType}`);
  }
  if (filter.actor === "me") {
    conditions.push(Prisma.sql`a.actor_member_id = ${self}::uuid`);
  } else if (isUuid(filter.actor)) {
    // Filtering by a person the viewer cannot see in the directory would say which former member did what.
    conditions.push(
      seesInactive
        ? Prisma.sql`a.actor_member_id = ${filter.actor}::uuid`
        : Prisma.sql`a.actor_member_id = ${filter.actor}::uuid AND EXISTS (
            SELECT 1 FROM organization_members m
             WHERE m.organization_id = a.organization_id AND m.id = a.actor_member_id AND m.status = 'ACTIVE')`,
    );
  }
  if (isDay(filter.from)) conditions.push(Prisma.sql`a.created_at >= ${startOfDay(filter.from)}::timestamptz`);
  if (isDay(filter.to)) conditions.push(Prisma.sql`a.created_at < ${startOfDay(addDays(filter.to, 1))}::timestamptz`);

  const search = searchTerm(filter.search);
  if (search) {
    const pattern = `%${search}%`;
    const actions = actionsMatching(filter.search ?? "");
    // Words match the kind of event, the names and numbers the entry itself recorded, and the name of
    // an actor the viewer may see. Record names that the trail does not hold are not searched.
    conditions.push(Prisma.sql`(
         a.action = ANY(${actions}::text[])
      OR a.metadata->>'name' ILIKE ${pattern}
      OR a.metadata->>'number' ILIKE ${pattern}
      OR EXISTS (
           SELECT 1 FROM organization_members m JOIN users u ON u.id = m.user_id
            WHERE m.organization_id = a.organization_id AND m.id = a.actor_member_id
              AND (${seesInactive}::boolean OR m.status = 'ACTIVE')
              AND u.name ILIKE ${pattern})
    )`);
  }
  const where = Prisma.join(conditions, " AND ");

  const [{ total }] = await db().$queryRaw<[{ total: number }]>`SELECT count(*)::int AS total FROM activity_logs a WHERE ${where}`;
  const pageCount = Math.max(1, Math.ceil(total / ACTIVITY_PAGE_SIZE));
  const wanted = typeof filter.page === "number" && Number.isInteger(filter.page) && filter.page > 0 ? filter.page : 1;
  const page = Math.min(wanted, pageCount);
  const rows = await db().$queryRaw<Row[]>`
    SELECT a.id, a.actor_member_id, a.action, a.entity_type, a.entity_id, a.metadata, a.created_at
      FROM activity_logs a
     WHERE ${where}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ${ACTIVITY_PAGE_SIZE} OFFSET ${(page - 1) * ACTIVITY_PAGE_SIZE}`;

  return { items: await present(context, rows), total, page, pageCount, pageSize: ACTIVITY_PAGE_SIZE, scope: seesAll ? "all" : "own" };
}

/** Names and links for a page of entries: one query per kind of thing on the page. */
async function present(context: TenantContext, rows: Row[]): Promise<ActivityItem[]> {
  if (rows.length === 0) return [];
  const organizationId = context.organization.id;
  const self = context.membership.id;
  const seesInactive = can(context.role, "members:view_inactive");
  const finance = can(context.role, "finance:view");
  const idsOf = (kind: string) => [...new Set(rows.filter((row) => row.entity_type === kind && row.entity_id).map((row) => row.entity_id as string))];

  const memberIds = new Set<string>();
  for (const row of rows) {
    if (row.actor_member_id) memberIds.add(row.actor_member_id);
    if (row.entity_type === "member" && row.entity_id) memberIds.add(row.entity_id);
    for (const id of referencedMemberIds(row.metadata)) memberIds.add(id);
  }
  const paymentInvoiceIds = rows
    .filter((row) => row.entity_type === "payment")
    .map((row) => (row.metadata as Record<string, unknown> | null)?.invoiceId)
    .filter(isUuid);
  const invoiceIds = [...new Set([...idsOf("invoice"), ...paymentInvoiceIds])];
  const taskIds = idsOf("task");
  const projectIdsOnPage = idsOf("project");

  const [members, tasks, departments, clients, invoices, expenses, categories] = await Promise.all([
    db().organizationMember.findMany({
      where: { organizationId, id: { in: [...memberIds] } },
      select: { id: true, status: true, user: { select: { name: true } } },
    }),
    taskIds.length ? db().task.findMany({ where: { organizationId, id: { in: taskIds } }, select: { id: true, title: true, projectId: true } }) : [],
    idsOf("department").length ? db().department.findMany({ where: { organizationId, id: { in: idsOf("department") } }, select: { id: true, name: true } }) : [],
    finance && idsOf("client").length ? db().client.findMany({ where: { organizationId, id: { in: idsOf("client") } }, select: { id: true, name: true } }) : [],
    finance && invoiceIds.length ? db().invoice.findMany({ where: { organizationId, id: { in: invoiceIds } }, select: { id: true, number: true } }) : [],
    idsOf("expense").length
      ? db().expense.findMany({
          where: { organizationId, id: { in: idsOf("expense") }, ...(can(context.role, "expenses:view_all") ? {} : { submittedByMemberId: self }) },
          select: { id: true, title: true },
        })
      : [],
    idsOf("expense_category").length
      ? db().expenseCategory.findMany({ where: { organizationId, id: { in: idsOf("expense_category") } }, select: { id: true, name: true } })
      : [],
  ]);
  // Projects are looked up through the same filter as the project list, for the tasks' projects too.
  const projectIds = [...new Set([...projectIdsOnPage, ...tasks.map((task) => task.projectId)])];
  const projects = projectIds.length
    ? await db().project.findMany({
        where: { ...visibleProjects(organizationId, { memberId: self, role: context.role }), id: { in: projectIds } },
        select: { id: true, name: true },
      })
    : [];

  const memberById = new Map(members.map((member) => [member.id, member]));
  const visibleMember = (id: unknown) => {
    const member = typeof id === "string" ? memberById.get(id) : undefined;
    return member && (member.status === "ACTIVE" || seesInactive) ? member : undefined;
  };
  const who = (id: unknown): string => {
    if (id === null || id === undefined) return "nobody";
    return visibleMember(id)?.user.name ?? "a former member";
  };
  const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]));
  const projectById = byId(projects);
  const taskById = byId(tasks);
  const departmentById = byId(departments);
  const clientById = byId(clients);
  const invoiceById = byId(invoices);
  const expenseById = byId(expenses);
  const categoryById = byId(categories);

  const targetOf = (row: Row): ActivityItem["target"] => {
    const kind = activityEntityLabels[row.entity_type as ActivityEntityType] ?? "Record";
    const id = row.entity_id;
    if (!id) return null;
    switch (row.entity_type as ActivityEntityType) {
      case "project": {
        const project = projectById.get(id);
        return project ? { kind, currentName: project.name, path: `/projects/${project.id}` } : null;
      }
      case "task": {
        const task = taskById.get(id);
        return task && projectById.has(task.projectId) ? { kind, currentName: task.title, path: `/projects/${task.projectId}/tasks/${task.id}` } : null;
      }
      case "department": {
        const department = departmentById.get(id);
        // A deleted department has no page; its name at the time is in the sentence.
        return department ? { kind, currentName: department.name, path: `/departments/${department.id}` } : null;
      }
      case "member": {
        const member = visibleMember(id);
        return member ? { kind, currentName: member.user.name, path: `/employees/${id}` } : { kind, currentName: "a former member", path: null };
      }
      case "client": {
        const client = clientById.get(id);
        return client ? { kind, currentName: client.name, path: `/finance/clients/${client.id}` } : null;
      }
      case "invoice": {
        const invoice = invoiceById.get(id);
        return invoice ? { kind, currentName: invoice.number ?? "Draft, no number yet", path: `/finance/invoices/${invoice.id}` } : null;
      }
      case "payment": {
        const invoiceId = (row.metadata as Record<string, unknown> | null)?.invoiceId;
        const invoice = typeof invoiceId === "string" ? invoiceById.get(invoiceId) : undefined;
        return invoice ? { kind: "Invoice", currentName: invoice.number ?? "Draft, no number yet", path: `/finance/invoices/${invoice.id}` } : null;
      }
      case "expense": {
        const expense = expenseById.get(id);
        return expense ? { kind, currentName: expense.title, path: `/finance/expenses/${expense.id}` } : null;
      }
      case "expense_category": {
        const category = categoryById.get(id);
        return category ? { kind, currentName: category.name, path: can(context.role, "expense_categories:manage") ? "/finance/expenses/categories" : null } : null;
      }
      case "invitation":
        return can(context.role, "invitations:manage") ? { kind, currentName: null, path: "/members" } : null;
      case "organization":
        return null;
      default:
        return null;
    }
  };

  return rows.map((row): ActivityItem => {
    const actor = row.actor_member_id ? visibleMember(row.actor_member_id) : undefined;
    return {
      id: row.id,
      action: row.action,
      label: isActivityAction(row.action) ? activityDefinitions[row.action].label : "Event",
      category: isActivityAction(row.action) ? activityDefinitions[row.action].category : null,
      createdAt: row.created_at,
      actor:
        row.actor_member_id === null
          ? { name: "System", kind: "system", isSelf: false }
          : actor
            ? { name: actor.user.name, kind: "member", isSelf: row.actor_member_id === self }
            : { name: "A former member", kind: "former", isSelf: false },
      summary: describeActivity(row.action, row.metadata, who),
      target: targetOf(row),
    };
  });
}

/** People the timeline can be filtered by: those the viewer may see in the directory. */
export async function listActivityActors(context: TenantContext): Promise<{ memberId: string; name: string }[]> {
  assertTenantContext(context);
  const rows = await db().organizationMember.findMany({
    where: { organizationId: context.organization.id, ...(can(context.role, "members:view_inactive") ? {} : { status: "ACTIVE" }) },
    select: { id: true, user: { select: { name: true } } },
    orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
    take: 300,
  });
  return rows.map((row) => ({ memberId: row.id, name: row.user.name }));
}
