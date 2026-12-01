"use server";

import { fieldErrorsOf, type FormState } from "@/lib/form-state";
import { DomainError } from "@/server/errors";
import { createClient, setClientArchived, updateClient } from "@/server/finance/clients";
import {
  approveExpense,
  createCategory,
  createExpense,
  deleteExpense,
  markExpensePaid,
  rejectExpense,
  renameCategory,
  reopenExpense,
  setCategoryArchived,
  submitExpense,
  updateExpense,
} from "@/server/finance/expenses";
import {
  createInvoice,
  deleteInvoice,
  issueInvoice,
  recordPayment,
  reversePayment,
  updateInvoice,
  voidInvoice,
} from "@/server/finance/invoices";
import type { TenantContext } from "@/server/tenant/context";

import { failureState } from "../organizations/messages";
import { withNotice, type OrganizationNotice } from "../organizations/notices";
import { idSchema } from "../projects/schemas";
import { tenantAction, text, type ActionOutcome } from "../tenant-action";
import { categorySchema, clientSchema, expenseSchema, invoiceSchema, MAX_FORM_LINES, paymentSchema, reasonSchema } from "./schemas";

/**
 * Finance Server Actions. All go through `tenantAction`: session and active
 * membership first, then validation, then a service that authorizes against
 * current database state under the organization lock.
 *
 * What a request can and cannot say:
 * - Ids in a form (client, invoice, payment, expense, category) are lookup
 *   keys. Each service resolves them inside the caller's organization; an id
 *   from elsewhere is "not found".
 * - No action reads an organization id, a role, a status, a currency, a
 *   submitter, a reviewer, or any total. An invoice is described by its lines,
 *   a discount and a tax rate; every figure is computed by the service. Extra
 *   fields in a forged request are simply never looked at.
 */

const base = (context: TenantContext) => `/${context.organization.slug}/finance`;
const clientPath = (context: TenantContext, id: string) => `${base(context)}/clients/${id}`;
const invoicePath = (context: TenantContext, id: string) => `${base(context)}/invoices/${id}`;
const expensePath = (context: TenantContext, id: string) => `${base(context)}/expenses/${id}`;
const categoriesPath = (context: TenantContext) => `${base(context)}/expenses/categories`;

const done = (path: string, notice: OrganizationNotice): ActionOutcome => ({ redirectTo: withNotice(path, notice) });
const invalidInput = (operation: string) => failureState(new DomainError("invalid", "invalid_input"), operation);

const id = (form: FormData, name: string): string | null => {
  const parsed = idSchema.safeParse(text(form, name));
  return parsed.success ? parsed.data : null;
};

/** A service refusal, with what the user typed put back in the form. */
function refused(error: unknown, operation: string, values: Record<string, string>): FormState {
  if (error instanceof DomainError) return { ...failureState(error, operation), values };
  throw error;
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

const clientValues = (form: FormData) => ({
  name: text(form, "name"),
  companyName: text(form, "companyName"),
  email: text(form, "email"),
  phone: text(form, "phone"),
  billingAddress: text(form, "billingAddress"),
  notes: text(form, "notes"),
});

export async function createClientAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "createClient", async (context) => {
    const values = clientValues(form);
    const parsed = clientSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    try {
      const client = await createClient(context, parsed.data);
      return done(clientPath(context, client.id), "client-created");
    } catch (error) {
      return refused(error, "createClient", values);
    }
  });
}

export async function updateClientAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateClient", async (context) => {
    const clientId = id(form, "clientId");
    if (!clientId) return invalidInput("updateClient");
    const values = clientValues(form);
    const parsed = clientSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    try {
      await updateClient(context, clientId, parsed.data);
      return done(clientPath(context, clientId), "client-saved");
    } catch (error) {
      return refused(error, "updateClient", values);
    }
  });
}

function clientArchive(archived: boolean) {
  const operation = archived ? "archiveClient" : "restoreClient";
  return (form: FormData) =>
    tenantAction(form, operation, async (context) => {
      const clientId = id(form, "clientId");
      if (!clientId) return invalidInput(operation);
      await setClientArchived(context, clientId, archived);
      return done(clientPath(context, clientId), archived ? "client-archived" : "client-restored");
    });
}

export async function archiveClientAction(_previous: FormState, form: FormData): Promise<FormState> {
  return clientArchive(true)(form);
}

export async function restoreClientAction(_previous: FormState, form: FormData): Promise<FormState> {
  return clientArchive(false)(form);
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

const strings = (form: FormData, name: string): string[] =>
  form
    .getAll(name)
    .slice(0, MAX_FORM_LINES + 1)
    .map((value) => (typeof value === "string" ? value : ""));

/**
 * The invoice as typed. Lines arrive as three parallel lists. A row left
 * completely empty is ignored; a partly filled one is kept and fails
 * validation, so nothing typed is dropped silently.
 */
function invoiceValues(form: FormData) {
  const descriptions = strings(form, "itemDescription");
  const quantities = strings(form, "itemQuantity");
  const unitPrices = strings(form, "itemUnitPrice");
  const count = Math.max(descriptions.length, quantities.length, unitPrices.length);
  const items = [];
  for (let index = 0; index < count; index += 1) {
    const item = {
      description: descriptions[index] ?? "",
      quantity: quantities[index] ?? "",
      unitPrice: unitPrices[index] ?? "",
    };
    if (item.description.trim() === "" && item.quantity.trim() === "" && item.unitPrice.trim() === "") continue;
    items.push(item);
  }
  const fields = {
    clientId: text(form, "clientId"),
    issueDate: text(form, "issueDate"),
    dueDate: text(form, "dueDate"),
    discount: text(form, "discount"),
    taxRate: text(form, "taxRate"),
    notes: text(form, "notes"),
  };
  return { fields, items };
}

export async function createInvoiceAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "createInvoice", async (context) => {
    const { fields, items } = invoiceValues(form);
    const parsed = invoiceSchema.safeParse({ ...fields, items });
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values: fields };
    try {
      const invoice = await createInvoice(context, parsed.data);
      return done(invoicePath(context, invoice.id), "invoice-created");
    } catch (error) {
      return refused(error, "createInvoice", fields);
    }
  });
}

export async function updateInvoiceAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateInvoice", async (context) => {
    const invoiceId = id(form, "invoiceId");
    if (!invoiceId) return invalidInput("updateInvoice");
    const { fields, items } = invoiceValues(form);
    const parsed = invoiceSchema.safeParse({ ...fields, items });
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values: fields };
    try {
      await updateInvoice(context, invoiceId, parsed.data);
      return done(invoicePath(context, invoiceId), "invoice-saved");
    } catch (error) {
      return refused(error, "updateInvoice", fields);
    }
  });
}

export async function deleteInvoiceAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "deleteInvoice", async (context) => {
    const invoiceId = id(form, "invoiceId");
    if (!invoiceId) return invalidInput("deleteInvoice");
    await deleteInvoice(context, invoiceId);
    return done(`${base(context)}/invoices`, "invoice-deleted");
  });
}

export async function issueInvoiceAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "issueInvoice", async (context) => {
    const invoiceId = id(form, "invoiceId");
    if (!invoiceId) return invalidInput("issueInvoice");
    await issueInvoice(context, invoiceId);
    return done(invoicePath(context, invoiceId), "invoice-issued");
  });
}

/** A reason typed into a confirmation. Shown again, next to its field, when it is missing. */
function reasonOf(form: FormData): { ok: true; reason: string } | { ok: false; state: FormState } {
  const value = text(form, "reason");
  const parsed = reasonSchema.safeParse(value);
  if (parsed.success) return { ok: true, reason: parsed.data };
  return {
    ok: false,
    state: { status: "error", fieldErrors: { reason: parsed.error.issues[0]?.message ?? "Give a reason." }, values: { reason: value } },
  };
}

export async function voidInvoiceAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "voidInvoice", async (context) => {
    const invoiceId = id(form, "invoiceId");
    if (!invoiceId) return invalidInput("voidInvoice");
    const reason = reasonOf(form);
    if (!reason.ok) return reason.state;
    await voidInvoice(context, invoiceId, reason.reason);
    return done(invoicePath(context, invoiceId), "invoice-voided");
  });
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

export async function recordPaymentAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "recordPayment", async (context) => {
    const invoiceId = id(form, "invoiceId");
    if (!invoiceId) return invalidInput("recordPayment");
    const values = {
      amount: text(form, "amount"),
      paidOn: text(form, "paidOn"),
      method: text(form, "method"),
      reference: text(form, "reference"),
      notes: text(form, "notes"),
    };
    const parsed = paymentSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    try {
      await recordPayment(context, invoiceId, parsed.data);
      return done(invoicePath(context, invoiceId), "payment-recorded");
    } catch (error) {
      return refused(error, "recordPayment", values);
    }
  });
}

export async function reversePaymentAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "reversePayment", async (context) => {
    const invoiceId = id(form, "invoiceId");
    const paymentId = id(form, "paymentId");
    if (!invoiceId || !paymentId) return invalidInput("reversePayment");
    const reason = reasonOf(form);
    if (!reason.ok) return reason.state;
    await reversePayment(context, invoiceId, paymentId, reason.reason);
    return done(invoicePath(context, invoiceId), "payment-reversed");
  });
}

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

const expenseValues = (form: FormData) => ({
  title: text(form, "title"),
  description: text(form, "description"),
  vendor: text(form, "vendor"),
  receiptReference: text(form, "receiptReference"),
  amount: text(form, "amount"),
  categoryId: text(form, "categoryId"),
  expenseDate: text(form, "expenseDate"),
});

export async function createExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "createExpense", async (context) => {
    const values = expenseValues(form);
    const parsed = expenseSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    try {
      const expense = await createExpense(context, parsed.data);
      return done(expensePath(context, expense.id), "expense-created");
    } catch (error) {
      return refused(error, "createExpense", values);
    }
  });
}

export async function updateExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateExpense", async (context) => {
    const expenseId = id(form, "expenseId");
    if (!expenseId) return invalidInput("updateExpense");
    const values = expenseValues(form);
    const parsed = expenseSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    try {
      await updateExpense(context, expenseId, parsed.data);
      return done(expensePath(context, expenseId), "expense-saved");
    } catch (error) {
      return refused(error, "updateExpense", values);
    }
  });
}

/**
 * One expense transition. Which transitions a person may make is decided by
 * the service from the expense and the actor as stored now: sending this
 * request by hand gets exactly the answer the button would.
 */
function expenseTransition(
  operation: string,
  run: (context: TenantContext, expenseId: string) => Promise<void>,
  notice: OrganizationNotice,
  after: "expense" | "list" = "expense",
) {
  return (form: FormData) =>
    tenantAction(form, operation, async (context) => {
      const expenseId = id(form, "expenseId");
      if (!expenseId) return invalidInput(operation);
      await run(context, expenseId);
      return done(after === "list" ? `${base(context)}/expenses` : expensePath(context, expenseId), notice);
    });
}

export async function deleteExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return expenseTransition("deleteExpense", deleteExpense, "expense-deleted", "list")(form);
}

export async function submitExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return expenseTransition("submitExpense", submitExpense, "expense-submitted")(form);
}

export async function reopenExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return expenseTransition("reopenExpense", reopenExpense, "expense-reopened")(form);
}

export async function approveExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return expenseTransition("approveExpense", approveExpense, "expense-approved")(form);
}

export async function payExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return expenseTransition("payExpense", markExpensePaid, "expense-paid")(form);
}

export async function rejectExpenseAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "rejectExpense", async (context) => {
    const expenseId = id(form, "expenseId");
    if (!expenseId) return invalidInput("rejectExpense");
    const reason = reasonOf(form);
    if (!reason.ok) return reason.state;
    await rejectExpense(context, expenseId, reason.reason);
    return done(expensePath(context, expenseId), "expense-rejected");
  });
}

// ---------------------------------------------------------------------------
// Expense categories
// ---------------------------------------------------------------------------

/** A taken name is the user's to fix: show it on the name field. */
function categoryRefused(error: unknown, operation: string, values: Record<string, string>): FormState {
  if (error instanceof DomainError && error.reason === "expense_category_name_taken") {
    return { status: "error", code: error.reason, fieldErrors: { name: failureState(error, operation).message ?? "" }, values };
  }
  return refused(error, operation, values);
}

export async function createCategoryAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "createCategory", async (context) => {
    const values = { name: text(form, "name") };
    const parsed = categorySchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    try {
      await createCategory(context, parsed.data.name);
      return done(categoriesPath(context), "category-created");
    } catch (error) {
      return categoryRefused(error, "createCategory", values);
    }
  });
}

export async function renameCategoryAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "renameCategory", async (context) => {
    const categoryId = id(form, "categoryId");
    if (!categoryId) return invalidInput("renameCategory");
    const values = { name: text(form, "name") };
    const parsed = categorySchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
    try {
      await renameCategory(context, categoryId, parsed.data.name);
      return done(categoriesPath(context), "category-saved");
    } catch (error) {
      return categoryRefused(error, "renameCategory", values);
    }
  });
}

function categoryArchive(archived: boolean) {
  const operation = archived ? "archiveCategory" : "restoreCategory";
  return (form: FormData) =>
    tenantAction(form, operation, async (context) => {
      const categoryId = id(form, "categoryId");
      if (!categoryId) return invalidInput(operation);
      await setCategoryArchived(context, categoryId, archived);
      return done(categoriesPath(context), archived ? "category-archived" : "category-restored");
    });
}

export async function archiveCategoryAction(_previous: FormState, form: FormData): Promise<FormState> {
  return categoryArchive(true)(form);
}

export async function restoreCategoryAction(_previous: FormState, form: FormData): Promise<FormState> {
  return categoryArchive(false)(form);
}
