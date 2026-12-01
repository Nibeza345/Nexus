import { can } from "./permissions";
import type { Role } from "./roles";

/**
 * The rules of the finance module that depend on more than a role: the
 * lifecycles of invoices and expenses, and who may do what to a particular
 * expense. Pure, like roles.ts: the services load current state inside a
 * locked transaction and ask these functions.
 *
 * Who may do what
 * ---------------
 *                                         OWNER  ADMIN  MANAGER  EMPLOYEE
 *  Financial overview, clients, invoices   yes    yes    view     no
 *  Create and edit clients                 yes    yes    no       no
 *  Create, edit, issue, void invoices      yes    yes    no       no
 *  Record and reverse payments             yes    yes    no       no
 *  See every expense                       yes    yes    yes      no
 *  See, create, edit, submit one's own     yes    yes    yes      yes
 *  Approve or reject another's expense     yes    yes    yes      no
 *  Approve or reject one's own expense     no     no     no       no
 *  Mark an approved expense paid           yes    yes    no       no
 *  Manage expense categories               yes    yes    no       no
 *
 * Being a department manager or a project lead changes none of this.
 */

export const INVOICE_STATUSES = ["DRAFT", "ISSUED", "PARTIALLY_PAID", "PAID", "VOID"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const PAYMENT_METHODS = ["BANK_TRANSFER", "CASH", "CARD", "MOBILE_MONEY", "CHEQUE", "OTHER"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const EXPENSE_STATUSES = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "PAID"] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const invoiceStatusLabels: Record<InvoiceStatus, string> = {
  DRAFT: "Draft",
  ISSUED: "Issued",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
  VOID: "Void",
};

export const paymentMethodLabels: Record<PaymentMethod, string> = {
  BANK_TRANSFER: "Bank transfer",
  CASH: "Cash",
  CARD: "Card",
  MOBILE_MONEY: "Mobile money",
  CHEQUE: "Cheque",
  OTHER: "Other",
};

export const expenseStatusLabels: Record<ExpenseStatus, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Awaiting approval",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  PAID: "Paid",
};

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

/**
 * The status an issued invoice has, given what has been paid against it.
 * It is never chosen: it follows from the two amounts. (The database holds
 * the same rule in a CHECK constraint.)
 */
export function paymentStatus(amountPaidMinor: bigint, totalMinor: bigint): "ISSUED" | "PARTIALLY_PAID" | "PAID" {
  if (amountPaidMinor <= 0n) return "ISSUED";
  return amountPaidMinor >= totalMinor ? "PAID" : "PARTIALLY_PAID";
}

/** Statuses in which money is still owed. */
export const isOutstanding = (status: InvoiceStatus): boolean => status === "ISSUED" || status === "PARTIALLY_PAID";

/**
 * Overdue is derived, never stored: money is still owed and the due date
 * (a calendar day, YYYY-MM-DD) is before today. Due today is not overdue.
 */
export function isOverdue(status: InvoiceStatus, dueDate: string | null, today: string): boolean {
  return isOutstanding(status) && dueDate !== null && dueDate < today;
}

export interface InvoiceActions {
  /** Change the client, dates, lines, discount, tax, notes. Drafts only. */
  edit: boolean;
  /** Remove it entirely. Drafts only: a draft has no number, so nothing is lost. */
  remove: boolean;
  issue: boolean;
  recordPayment: boolean;
  /**
   * Void it. Only while nothing is paid against it: an invoice with payments
   * must have them reversed first, so the history shows what happened to
   * the money before it shows the invoice withdrawn.
   */
  void: boolean;
}

/** What may be done to an invoice in a given status, by someone allowed to manage invoices. */
export function invoiceActions(status: InvoiceStatus): InvoiceActions {
  return {
    edit: status === "DRAFT",
    remove: status === "DRAFT",
    issue: status === "DRAFT",
    recordPayment: isOutstanding(status),
    void: status === "ISSUED",
  };
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

/**
 * The expense lifecycle:
 *
 *   DRAFT ──submit──▶ SUBMITTED ──approve──▶ APPROVED ──pay──▶ PAID
 *     ▲                   │
 *     └────reopen──── REJECTED ◀──reject──┘
 *
 * A draft is the only state its owner can edit or delete. A rejected expense
 * is corrected by reopening it as a draft and submitting it again; the
 * rejection stays in the audit trail. PAID is final.
 */
export type ExpenseAction = "edit" | "remove" | "submit" | "reopen" | "approve" | "reject" | "pay";

const FROM: Record<ExpenseAction, readonly ExpenseStatus[]> = {
  edit: ["DRAFT"],
  remove: ["DRAFT"],
  submit: ["DRAFT"],
  reopen: ["REJECTED"],
  approve: ["SUBMITTED"],
  reject: ["SUBMITTED"],
  pay: ["APPROVED"],
};

export type ExpenseDenial = "insufficient_role" | "self_review" | "expense_wrong_status";
export type ExpenseDecision = { allowed: true } | { allowed: false; reason: ExpenseDenial };

export interface ExpenseActor {
  role: Role;
  /** Whether the actor is the member whose expense this is. */
  isSubmitter: boolean;
}

/** Whether the actor may see an expense at all. */
export function canViewExpense(actor: ExpenseActor): boolean {
  return actor.isSubmitter || can(actor.role, "expenses:view_all");
}

/**
 * Whether an actor may perform an action on an expense in a given status.
 *
 * Order matters for what is disclosed: role first, then the self-review
 * rule, then the status. Someone who may not review at all is told only
 * that; someone reviewing their own is told that, whatever its status.
 */
export function decideExpenseAction(action: ExpenseAction, actor: ExpenseActor, status: ExpenseStatus): ExpenseDecision {
  const deny = (reason: ExpenseDenial): ExpenseDecision => ({ allowed: false, reason });

  switch (action) {
    case "edit":
    case "remove":
    case "submit":
    case "reopen":
      // Only the person whose expense it is. Not their manager, not an owner.
      if (!actor.isSubmitter) return deny("insufficient_role");
      break;
    case "approve":
    case "reject":
      if (!can(actor.role, "expenses:review")) return deny("insufficient_role");
      // The rule that has no exception, for any role.
      if (actor.isSubmitter) return deny("self_review");
      break;
    case "pay":
      if (!can(actor.role, "expenses:pay")) return deny("insufficient_role");
      break;
  }
  return FROM[action].includes(status) ? { allowed: true } : deny("expense_wrong_status");
}

/** Every action the actor may take on an expense now, for deciding which controls to render. */
export function expenseActions(actor: ExpenseActor, status: ExpenseStatus): Record<ExpenseAction, boolean> {
  const actions = ["edit", "remove", "submit", "reopen", "approve", "reject", "pay"] as const;
  return Object.fromEntries(actions.map((action) => [action, decideExpenseAction(action, actor, status).allowed])) as Record<
    ExpenseAction,
    boolean
  >;
}
