import "server-only";

import { recordActivity } from "@/server/audit/activity";
import { memberName, notify } from "@/server/notifications/notify";
import { quoted } from "@/server/notifications/types";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { conflict, forbidden, notFound } from "@/server/errors";
import { withOrganizationLock, type CurrentActor, type Tx } from "@/server/organizations/transaction";
import { formatDate, isUuid, parseDate } from "@/server/projects/access";
import {
  canViewExpense,
  decideExpenseAction,
  expenseActions,
  EXPENSE_STATUSES,
  type ExpenseAction,
  type ExpenseStatus,
} from "@/server/rbac/finance";
import { can } from "@/server/rbac/permissions";
import { ROLES } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { displayStored, parseAmount, toStored } from "./money";
import { FINANCE_PAGE_SIZE, line, minor, must, organizationCurrency, pageOf, paragraph, storedMoney, type Money } from "./shared";

/**
 * Expenses and their categories.
 *
 * An expense belongs to the member who created it. Everyone can file and
 * see their own; owners, admins and managers see everyone's and review
 * them; owners and admins mark approved ones paid. The lifecycle and the
 * rule that nobody reviews their own expense live in rbac/finance.ts, and
 * the database holds the same rule in a CHECK constraint.
 *
 * An expense the caller may not see is reported as not found, exactly like
 * one that does not exist or belongs to another organization.
 *
 * Every transition re-reads the expense and the actor under the
 * organization lock, so two reviewers acting at once are handled one after
 * the other: the second finds it already reviewed and is told so. Nothing is
 * overwritten.
 *
 * "Paid" records that the organization says it has paid the expense. Like
 * invoice payments it is entered by hand; nothing here moves money.
 */

export interface ExpenseInput {
  title: string;
  description: string | null;
  vendor: string | null;
  receiptReference: string | null;
  amount: string;
  categoryId: string;
  /** YYYY-MM-DD */
  expenseDate: string;
}

export interface ExpenseListItem {
  id: string;
  title: string;
  vendor: string | null;
  amount: Money;
  status: ExpenseStatus;
  expenseDate: string;
  categoryName: string;
  submittedByName: string;
  mine: boolean;
}

export interface ExpensePage {
  items: ExpenseListItem[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  /** Whether the viewer sees everyone's expenses, or only their own. */
  seesAll: boolean;
}

export interface ExpenseDetail extends ExpenseListItem {
  description: string | null;
  receiptReference: string | null;
  categoryId: string;
  categoryArchived: boolean;
  submittedAt: Date | null;
  reviewerName: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  paidAt: Date | null;
  paidByName: string | null;
  createdAt: Date;
  updatedAt: Date;
  actions: Record<ExpenseAction, boolean>;
}

export interface CategoryItem {
  id: string;
  name: string;
  archived: boolean;
  expenseCount: number;
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";

async function categoryNameTaken(tx: Tx, organizationId: string, name: string, exceptId?: string): Promise<boolean> {
  const existing = await tx.expenseCategory.findFirst({
    where: { organizationId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  return existing !== null;
}

export async function createCategory(context: TenantContext, name: string): Promise<{ id: string }> {
  const cleaned = must(line(name, 80, true));
  try {
    return await withOrganizationLock(context, async (tx, actor) => {
      if (!can(actor.role, "expense_categories:manage")) throw forbidden("insufficient_role");
      const organizationId = context.organization.id;
      if (await categoryNameTaken(tx, organizationId, cleaned)) throw conflict("expense_category_name_taken");

      const category = await tx.expenseCategory.create({ data: { organizationId, name: cleaned }, select: { id: true } });
      await recordActivity(tx, {
        organizationId,
        actorMemberId: actor.memberId,
        action: "expense_category.created",
        entityType: "expense_category",
        entityId: category.id,
        metadata: { name: cleaned },
      });
      return category;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict("expense_category_name_taken");
    throw error;
  }
}

export async function renameCategory(context: TenantContext, categoryId: string, name: string): Promise<void> {
  const cleaned = must(line(name, 80, true));
  try {
    await withOrganizationLock(context, async (tx, actor) => {
      if (!can(actor.role, "expense_categories:manage")) throw forbidden("insufficient_role");
      const organizationId = context.organization.id;
      if (!isUuid(categoryId)) throw notFound("expense_category_not_found");
      const category = await tx.expenseCategory.findUnique({ where: { organizationId_id: { organizationId, id: categoryId } } });
      if (!category) throw notFound("expense_category_not_found");
      if (category.archivedAt !== null) throw conflict("expense_category_archived");
      if (category.name === cleaned) return;
      if (cleaned.toLowerCase() !== category.name.toLowerCase() && (await categoryNameTaken(tx, organizationId, cleaned, category.id))) {
        throw conflict("expense_category_name_taken");
      }

      await tx.expenseCategory.update({ where: { organizationId_id: { organizationId, id: category.id } }, data: { name: cleaned } });
      await recordActivity(tx, {
        organizationId,
        actorMemberId: actor.memberId,
        action: "expense_category.updated",
        entityType: "expense_category",
        entityId: category.id,
        metadata: { name: cleaned },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict("expense_category_name_taken");
    throw error;
  }
}

/** Archives or restores a category. Expenses already filed under it keep it. */
export async function setCategoryArchived(context: TenantContext, categoryId: string, archived: boolean): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "expense_categories:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    if (!isUuid(categoryId)) throw notFound("expense_category_not_found");
    const category = await tx.expenseCategory.findUnique({
      where: { organizationId_id: { organizationId, id: categoryId } },
      select: { id: true, archivedAt: true },
    });
    if (!category) throw notFound("expense_category_not_found");
    if ((category.archivedAt !== null) === archived) throw conflict("no_change");

    await tx.expenseCategory.update({
      where: { organizationId_id: { organizationId, id: category.id } },
      data: { archivedAt: archived ? new Date() : null },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: archived ? "expense_category.archived" : "expense_category.restored",
      entityType: "expense_category",
      entityId: category.id,
      metadata: {},
    });
  });
}

/** Categories, for everyone (they are needed to file an expense). Archived ones only on request. */
export async function listCategories(context: TenantContext, options: { includeArchived?: boolean } = {}): Promise<CategoryItem[]> {
  assertTenantContext(context);
  if (!can(context.role, "expenses:create")) throw forbidden("insufficient_role");
  const rows = await db().expenseCategory.findMany({
    where: { organizationId: context.organization.id, ...(options.includeArchived ? {} : { archivedAt: null }) },
    select: { id: true, name: true, archivedAt: true, _count: { select: { expenses: true } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 300,
  });
  return rows.map((row) => ({ id: row.id, name: row.name, archived: row.archivedAt !== null, expenseCount: row._count.expenses }));
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

function normalise(input: ExpenseInput, currency: string) {
  const amount = parseAmount(input.amount, currency);
  if (amount === null || amount <= 0n) must(undefined);
  return {
    title: must(line(input.title, 160, true)),
    description: must(paragraph(input.description, 2000)),
    vendor: must(line(input.vendor, 160)),
    receiptReference: must(line(input.receiptReference, 120)),
    amountMinor: amount as bigint,
    expenseDate: parseDate(input.expenseDate),
  };
}

/** A category of this organization that new expenses may use. */
async function loadCategory(tx: Tx, organizationId: string, categoryId: unknown, currentCategoryId?: string): Promise<string> {
  if (!isUuid(categoryId)) throw notFound("expense_category_not_found");
  const category = await tx.expenseCategory.findUnique({
    where: { organizationId_id: { organizationId, id: categoryId } },
    select: { id: true, archivedAt: true },
  });
  if (!category) throw notFound("expense_category_not_found");
  // Keeping the category an expense already has is fine; choosing an archived one is not.
  if (category.archivedAt !== null && category.id !== currentCategoryId) throw conflict("expense_category_archived");
  return category.id;
}

/**
 * Loads an expense for an actor and decides one action on it.
 * An expense the actor may not see is not found. Otherwise the decision
 * comes from `decideExpenseAction`, with the actor's role as stored now.
 */
async function loadFor(tx: Tx, organizationId: string, actor: CurrentActor, expenseId: unknown, action: ExpenseAction) {
  if (!isUuid(expenseId)) throw notFound("expense_not_found");
  const expense = await tx.expense.findUnique({ where: { organizationId_id: { organizationId, id: expenseId } } });
  if (!expense) throw notFound("expense_not_found");

  const who = { role: actor.role, isSubmitter: expense.submittedByMemberId === actor.memberId };
  if (!canViewExpense(who)) throw notFound("expense_not_found");

  const decision = decideExpenseAction(action, who, expense.status);
  if (!decision.allowed) {
    if (decision.reason === "expense_wrong_status") throw conflict("expense_wrong_status");
    throw forbidden(decision.reason);
  }
  return expense;
}

export async function createExpense(context: TenantContext, input: ExpenseInput): Promise<{ id: string }> {
  return withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "expenses:create")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const currency = await organizationCurrency(tx, organizationId);
    const { amountMinor, ...data } = normalise(input, currency);
    const categoryId = await loadCategory(tx, organizationId, input.categoryId);
    const amount = toStored(amountMinor, currency);

    const expense = await tx.expense.create({
      // The submitter is the actor. There is no input for it.
      data: { ...data, organizationId, amount, currency, categoryId, submittedByMemberId: actor.memberId },
      select: { id: true },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "expense.created",
      entityType: "expense",
      entityId: expense.id,
      metadata: { currency, amount, categoryId },
    });
    return expense;
  });
}

/** Edits a draft. Only its owner, only while it is a draft. */
export async function updateExpense(context: TenantContext, expenseId: string, input: ExpenseInput): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const expense = await loadFor(tx, organizationId, actor, expenseId, "edit");
    const { amountMinor, ...data } = normalise(input, expense.currency);
    const categoryId = await loadCategory(tx, organizationId, input.categoryId, expense.categoryId);
    const amount = toStored(amountMinor, expense.currency);

    await tx.expense.update({ where: { organizationId_id: { organizationId, id: expense.id } }, data: { ...data, amount, categoryId } });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "expense.updated",
      entityType: "expense",
      entityId: expense.id,
      metadata: { currency: expense.currency, amount, categoryId },
    });
  });
}

export async function deleteExpense(context: TenantContext, expenseId: string): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const expense = await loadFor(tx, organizationId, actor, expenseId, "remove");
    await tx.expense.delete({ where: { organizationId_id: { organizationId, id: expense.id } } });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "expense.deleted",
      entityType: "expense",
      entityId: expense.id,
      metadata: {},
    });
  });
}

/** Roles that hold `expenses:review`, for finding who to ask. `notify` checks the permission itself as well. */
const REVIEWER_ROLES = ROLES.filter((role) => can(role, "expenses:review"));

/** One transition, written once: check, update, record, notify. */
async function transition(
  context: TenantContext,
  expenseId: string,
  action: Exclude<ExpenseAction, "edit" | "remove">,
  rejectionReason?: string,
): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    const organizationId = context.organization.id;
    const expense = await loadFor(tx, organizationId, actor, expenseId, action);
    const now = new Date();
    const amount = toStored(minor(expense.amount, expense.currency), expense.currency);
    const audit = { organizationId, actorMemberId: actor.memberId, entityType: "expense", entityId: expense.id } as const;
    const where = { organizationId_id: { organizationId, id: expense.id } };

    switch (action) {
      case "submit":
        await tx.expense.update({ where, data: { status: "SUBMITTED", submittedAt: now } });
        await recordActivity(tx, { ...audit, action: "expense.submitted", metadata: { currency: expense.currency, amount } });
        break;
      case "reopen":
        // Back to a draft, for its owner to correct. The rejection stays in the audit trail.
        await tx.expense.update({
          where,
          data: { status: "DRAFT", submittedAt: null, reviewerMemberId: null, reviewedAt: null, rejectionReason: null },
        });
        await recordActivity(tx, { ...audit, action: "expense.reopened", metadata: {} });
        break;
      case "approve":
        // The reviewer is the actor, re-read under the lock: an active member, and (decided above) not the submitter.
        await tx.expense.update({ where, data: { status: "APPROVED", reviewerMemberId: actor.memberId, reviewedAt: now } });
        await recordActivity(tx, {
          ...audit,
          action: "expense.approved",
          metadata: { submittedByMemberId: expense.submittedByMemberId, currency: expense.currency, amount },
        });
        break;
      case "reject":
        await tx.expense.update({
          where,
          data: { status: "REJECTED", reviewerMemberId: actor.memberId, reviewedAt: now, rejectionReason: rejectionReason as string },
        });
        // Who and whose, not why: the reason is free text.
        await recordActivity(tx, { ...audit, action: "expense.rejected", metadata: { submittedByMemberId: expense.submittedByMemberId } });
        break;
      case "pay":
        await tx.expense.update({ where, data: { status: "PAID", paidAt: now, paidByMemberId: actor.memberId } });
        await recordActivity(tx, { ...audit, action: "expense.paid", metadata: { currency: expense.currency, amount } });
        break;
    }

    // Who is told. Submitting asks the people who can review it; a decision, or payment, answers the person who filed it.
    if (action !== "reopen") {
      const actorName = await memberName(tx, organizationId, actor.memberId);
      const what = `${quoted(expense.title)} (${displayStored(amount, expense.currency)})`;
      const target = { organizationId, actorMemberId: actor.memberId, entityId: expense.id };
      if (action === "submit") {
        const reviewers = await tx.organizationMember.findMany({
          where: { organizationId, status: "ACTIVE", role: { in: REVIEWER_ROLES }, id: { not: actor.memberId } },
          select: { id: true },
          orderBy: { joinedAt: "asc" },
          take: 100,
        });
        await notify(tx, {
          ...target,
          type: "EXPENSE_SUBMITTED",
          recipients: reviewers.map((member) => member.id),
          title: `${actorName} submitted an expense for approval`,
          body: `${what} is waiting for a decision.`,
        });
      } else {
        const outcome = { approve: ["EXPENSE_APPROVED", "approved"], reject: ["EXPENSE_REJECTED", "rejected"], pay: ["EXPENSE_PAID", "marked as paid"] } as const;
        const [type, verb] = outcome[action];
        await notify(tx, {
          ...target,
          type,
          recipients: [expense.submittedByMemberId],
          title: `Your expense was ${verb}`,
          // The reason for a rejection is on the expense itself; it is not copied into the notification.
          body: action === "reject" ? `${actorName} rejected ${what}. Open it to see why.` : `${actorName} ${verb} ${what}.`,
        });
      }
    }
  });
}

export const submitExpense = (context: TenantContext, expenseId: string) => transition(context, expenseId, "submit");
export const reopenExpense = (context: TenantContext, expenseId: string) => transition(context, expenseId, "reopen");
export const approveExpense = (context: TenantContext, expenseId: string) => transition(context, expenseId, "approve");
export const markExpensePaid = (context: TenantContext, expenseId: string) => transition(context, expenseId, "pay");

/** Rejecting requires a reason, shown to the submitter. */
export async function rejectExpense(context: TenantContext, expenseId: string, reason: string): Promise<void> {
  const cleaned = must(line(reason, 500, true));
  return transition(context, expenseId, "reject", cleaned);
}

export interface ExpenseFilter {
  /** "all" is honoured only for those who may see everyone's expenses. */
  scope?: "mine" | "all";
  status?: ExpenseStatus;
  categoryId?: string;
  search?: string;
  sort?: ExpenseSort;
  page?: number;
}

export const EXPENSE_SORTS = ["newest", "oldest", "amount"] as const;
export type ExpenseSort = (typeof EXPENSE_SORTS)[number];

/** Every order ends on the id, so pages never repeat or skip a row. */
const expenseOrder = {
  newest: [{ expenseDate: "desc" }, { id: "desc" }],
  oldest: [{ expenseDate: "asc" }, { id: "asc" }],
  amount: [{ amount: "desc" }, { id: "desc" }],
} as const;

const listSelect = {
  id: true,
  title: true,
  vendor: true,
  amount: true,
  currency: true,
  status: true,
  expenseDate: true,
  submittedByMemberId: true,
  category: { select: { name: true } },
  submittedBy: { select: { user: { select: { name: true } } } },
} as const;

type ListRow = {
  id: string;
  title: string;
  vendor: string | null;
  amount: { toFixed(decimals: number): string };
  currency: string;
  status: ExpenseStatus;
  expenseDate: Date;
  submittedByMemberId: string;
  category: { name: string };
  submittedBy: { user: { name: string } };
};

const toItem = (row: ListRow, viewerMemberId: string): ExpenseListItem => ({
  id: row.id,
  title: row.title,
  vendor: row.vendor,
  amount: storedMoney(row.amount, row.currency),
  status: row.status,
  expenseDate: formatDate(row.expenseDate),
  categoryName: row.category.name,
  submittedByName: row.submittedBy.user.name,
  mine: row.submittedByMemberId === viewerMemberId,
});

export async function listExpenses(context: TenantContext, filter: ExpenseFilter = {}): Promise<ExpensePage> {
  assertTenantContext(context);
  if (!can(context.role, "expenses:create")) throw forbidden("insufficient_role");
  const seesAll = can(context.role, "expenses:view_all");
  const search = searchTerm(filter.search);
  // Whatever is asked for, someone who may only see their own gets only their own.
  const mineOnly = !seesAll || filter.scope !== "all";

  const where = {
    organizationId: context.organization.id,
    ...(mineOnly ? { submittedByMemberId: context.membership.id } : {}),
    ...(filter.status && EXPENSE_STATUSES.includes(filter.status) ? { status: filter.status } : {}),
    ...(isUuid(filter.categoryId) ? { categoryId: filter.categoryId } : {}),
    ...(search
      ? { OR: [{ title: { contains: search, mode: "insensitive" as const } }, { vendor: { contains: search, mode: "insensitive" as const } }] }
      : {}),
  };

  const total = await db().expense.count({ where });
  const { page, pageCount, skip } = pageOf(filter.page, total);
  const rows = await db().expense.findMany({
    where,
    select: listSelect,
    orderBy: [...expenseOrder[filter.sort && EXPENSE_SORTS.includes(filter.sort) ? filter.sort : "newest"]],
    skip,
    take: FINANCE_PAGE_SIZE,
  });
  return { items: rows.map((row) => toItem(row, context.membership.id)), total, page, pageCount, pageSize: FINANCE_PAGE_SIZE, seesAll };
}

export async function getExpense(context: TenantContext, expenseId: string): Promise<ExpenseDetail> {
  assertTenantContext(context);
  if (!isUuid(expenseId)) throw notFound("expense_not_found");

  const row = await db().expense.findUnique({
    where: { organizationId_id: { organizationId: context.organization.id, id: expenseId } },
    include: {
      category: { select: { name: true, archivedAt: true } },
      submittedBy: { select: { user: { select: { name: true } } } },
      reviewer: { select: { user: { select: { name: true } } } },
      paidBy: { select: { user: { select: { name: true } } } },
    },
  });
  if (!row) throw notFound("expense_not_found");
  const who = { role: context.role, isSubmitter: row.submittedByMemberId === context.membership.id };
  if (!canViewExpense(who)) throw notFound("expense_not_found");

  return {
    ...toItem(row, context.membership.id),
    description: row.description,
    receiptReference: row.receiptReference,
    categoryId: row.categoryId,
    categoryArchived: row.category.archivedAt !== null,
    submittedAt: row.submittedAt,
    reviewerName: row.reviewer?.user.name ?? null,
    reviewedAt: row.reviewedAt,
    rejectionReason: row.rejectionReason,
    paidAt: row.paidAt,
    paidByName: row.paidBy?.user.name ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actions: expenseActions(who, row.status),
  };
}

/** Whether `expenseId` names an expense the caller may see. For the proxy gate. */
export async function expenseVisible(context: TenantContext, expenseId: unknown): Promise<boolean> {
  assertTenantContext(context);
  if (!isUuid(expenseId)) return false;
  const row = await db().expense.findUnique({
    where: { organizationId_id: { organizationId: context.organization.id, id: expenseId } },
    select: { submittedByMemberId: true },
  });
  return row !== null && canViewExpense({ role: context.role, isSubmitter: row.submittedByMemberId === context.membership.id });
}
