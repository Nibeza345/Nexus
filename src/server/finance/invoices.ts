import "server-only";

import { recordActivity } from "@/server/audit/activity";
import { memberName, notify } from "@/server/notifications/notify";
import { db } from "@/server/db/client";
import { searchTerm } from "@/server/db/like";
import { conflict, forbidden, notFound } from "@/server/errors";
import { withOrganizationLock, type Tx } from "@/server/organizations/transaction";
import { formatDate, isUuid, parseDate } from "@/server/projects/access";
import {
  invoiceActions,
  INVOICE_STATUSES,
  invoiceStatusLabels,
  isOverdue,
  PAYMENT_METHODS,
  paymentStatus,
  type InvoiceActions,
  type InvoiceStatus,
  type PaymentMethod,
} from "@/server/rbac/finance";
import { can } from "@/server/rbac/permissions";
import type { Role } from "@/server/rbac/roles";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import {
  calculateInvoice,
  displayMoney,
  formatInvoiceNumber,
  formatQuantity,
  formatRate,
  parseAmount,
  parseQuantity,
  parseRate,
  quantityFromStored,
  rateFromStored,
  toStored,
} from "./money";
import { FINANCE_PAGE_SIZE, line, minor, money, must, organizationCurrency, pageOf, paragraph, storedMoney, todayUtc, type Money } from "./shared";

/**
 * Invoices and the payments recorded against them.
 *
 * Lifecycle
 * ---------
 *   DRAFT ──issue──▶ ISSUED ──payment──▶ PARTIALLY_PAID ──payment──▶ PAID
 *     │                 │                      ▲   │
 *   delete             void                    └───┴── reversal moves it back
 *
 * - A DRAFT can be edited and deleted freely. It has no number.
 * - Issuing assigns the number, copies the client's details onto the invoice
 *   and fixes everything on it. From then on its contents never change: the
 *   database refuses it (NX007), not only this file.
 * - A wrong invoice is corrected by voiding it and issuing another. It can
 *   be voided only while nothing is paid against it; payments are reversed
 *   first, so the history shows what happened to the money. A void invoice
 *   keeps its number, and the number is never used again.
 * - Which of ISSUED / PARTIALLY_PAID / PAID an invoice is follows from what
 *   has been paid. OVERDUE is not a status: it is derived from the due date
 *   whenever the invoice is read.
 *
 * Figures
 * -------
 * Every figure is computed here from quantities, unit prices, a discount and
 * an optional tax rate (`calculateInvoice`). No function accepts a subtotal,
 * a line total or a total: there is no input through which a client could
 * supply one.
 *
 * Numbers
 * -------
 * The organization row carries the next sequence number. Issuing runs under
 * that row's lock and takes the number with a single
 * `UPDATE ... SET next = next + 1 ... RETURNING`, so two invoices issued at
 * the same moment get consecutive numbers, never the same one. A unique
 * index on (organization, number) is the backstop. Drafts consume no
 * number, so deleting a draft leaves no gap.
 *
 * Concurrency
 * -----------
 * Every write runs under the organization lock, so writes to one
 * organization's invoices and payments happen one after another: two
 * payments cannot both be checked against the same balance. Independently,
 * the database reconciles each invoice with its lines and payments at commit
 * (NX009) and caps the amount paid at the total.
 */

export interface InvoiceItemInput {
  description: string;
  quantity: string;
  unitPrice: string;
}

export interface InvoiceInput {
  clientId: string;
  /** YYYY-MM-DD, or null/empty while the draft has no date yet. */
  issueDate: string | null;
  dueDate: string | null;
  /** A fixed amount in the invoice's currency. Empty means none. */
  discount: string | null;
  /** A percentage. Null or empty means the invoice has no tax line. */
  taxRate: string | null;
  notes: string | null;
  items: InvoiceItemInput[];
}

export interface PaymentInput {
  amount: string;
  /** YYYY-MM-DD */
  paidOn: string;
  method: PaymentMethod;
  reference: string | null;
  notes: string | null;
}

export interface InvoiceListItem {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  overdue: boolean;
  clientId: string;
  clientName: string;
  issueDate: string | null;
  dueDate: string | null;
  total: Money;
  outstanding: Money;
}

export interface InvoicePage {
  items: InvoiceListItem[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
}

export interface InvoiceDetail extends InvoiceListItem {
  currency: string;
  clientCompany: string | null;
  clientEmail: string | null;
  clientAddress: string | null;
  clientArchived: boolean;
  notes: string | null;
  subtotal: Money;
  discount: Money;
  /** Percent as entered ("18", "7.5"), or null when the invoice has no tax. */
  taxRate: string | null;
  tax: Money;
  amountPaid: Money;
  items: { position: number; description: string; quantity: string; unitPrice: Money; lineTotal: Money }[];
  payments: {
    id: string;
    amount: Money;
    paidOn: string;
    method: PaymentMethod;
    reference: string | null;
    notes: string | null;
    recordedByName: string;
    createdAt: Date;
    reversed: boolean;
    reversedAt: Date | null;
    reversedByName: string | null;
    reversalReason: string | null;
  }[];
  createdByName: string;
  createdAt: Date;
  issuedAt: Date | null;
  voidedAt: Date | null;
  voidReason: string | null;
  /** What the viewer may do now. All false for someone who can only view. */
  actions: InvoiceActions;
  canManage: boolean;
  canRecordPayments: boolean;
}

export const MAX_INVOICE_LINES = 100;

function requireView(role: Role): void {
  if (!can(role, "finance:view")) throw forbidden("insufficient_role");
}

const optionalDate = (value: string | null): Date | null => (value === null || value === "" ? null : parseDate(value));

/** Everything about an invoice that is derived from its input, in one place. */
function prepare(input: InvoiceInput, currency: string) {
  if (!Array.isArray(input.items) || input.items.length > MAX_INVOICE_LINES) must(undefined);

  const items = input.items.map((item, index) => {
    const quantity = parseQuantity(item.quantity);
    const unitPrice = parseAmount(item.unitPrice, currency);
    if (quantity === null || unitPrice === null) must(undefined);
    return {
      position: index + 1,
      description: must(line(item.description, 500, true)),
      quantityThousandths: quantity as bigint,
      unitPriceMinor: unitPrice as bigint,
    };
  });

  const discount = input.discount === null || input.discount.trim() === "" ? 0n : parseAmount(input.discount, currency);
  const taxRate = input.taxRate === null || input.taxRate.trim() === "" ? null : parseRate(input.taxRate);
  if (discount === null || (input.taxRate !== null && input.taxRate.trim() !== "" && taxRate === null)) must(undefined);

  const issueDate = optionalDate(input.issueDate);
  const dueDate = optionalDate(input.dueDate);
  if (issueDate && dueDate && dueDate < issueDate) must(undefined);

  // A draft may have no lines yet; then every figure is zero.
  const empty = { lineTotals: [] as bigint[], subtotal: 0n, discount: 0n, taxable: 0n, tax: 0n, total: 0n };
  let totals = empty;
  if (items.length > 0) {
    const result = calculateInvoice(items, discount as bigint, taxRate, currency);
    if (!result.ok) must(undefined);
    else totals = result.totals;
  } else if ((discount as bigint) > 0n) {
    must(undefined);
  }

  return {
    issueDate,
    dueDate,
    notes: must(paragraph(input.notes, 2000)),
    taxRate,
    totals,
    items: items.map((item, index) => ({ ...item, lineTotalMinor: totals.lineTotals[index] ?? 0n })),
  };
}

type Prepared = ReturnType<typeof prepare>;

const invoiceColumns = (prepared: Prepared, currency: string) => ({
  issueDate: prepared.issueDate,
  dueDate: prepared.dueDate,
  notes: prepared.notes,
  subtotal: toStored(prepared.totals.subtotal, currency),
  discount: toStored(prepared.totals.discount, currency),
  taxRate: prepared.taxRate === null ? null : formatRate(prepared.taxRate),
  taxAmount: toStored(prepared.totals.tax, currency),
  total: toStored(prepared.totals.total, currency),
});

const itemRows = (prepared: Prepared, organizationId: string, invoiceId: string, currency: string) =>
  prepared.items.map((item) => ({
    organizationId,
    invoiceId,
    position: item.position,
    description: item.description,
    quantity: formatQuantity(item.quantityThousandths),
    unitPrice: toStored(item.unitPriceMinor, currency),
    lineTotal: toStored(item.lineTotalMinor, currency),
  }));

/** A client of this organization that can be invoiced, or the reason it cannot. */
async function loadClient(tx: Tx, organizationId: string, clientId: unknown) {
  if (!isUuid(clientId)) throw notFound("client_not_found");
  const client = await tx.client.findUnique({
    where: { organizationId_id: { organizationId, id: clientId } },
    select: { id: true, name: true, companyName: true, email: true, billingAddress: true, archivedAt: true },
  });
  if (!client) throw notFound("client_not_found");
  if (client.archivedAt !== null) throw conflict("client_archived");
  return client;
}

async function loadInvoice(tx: Tx, organizationId: string, invoiceId: unknown) {
  if (!isUuid(invoiceId)) throw notFound("invoice_not_found");
  const invoice = await tx.invoice.findUnique({ where: { organizationId_id: { organizationId, id: invoiceId } } });
  if (!invoice) throw notFound("invoice_not_found");
  return invoice;
}

export async function createInvoice(context: TenantContext, input: InvoiceInput): Promise<{ id: string }> {
  return withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "invoices:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const currency = await organizationCurrency(tx, organizationId);
    const prepared = prepare(input, currency);
    const client = await loadClient(tx, organizationId, input.clientId);

    const invoice = await tx.invoice.create({
      data: { ...invoiceColumns(prepared, currency), organizationId, clientId: client.id, currency, createdByMemberId: actor.memberId },
      select: { id: true },
    });
    if (prepared.items.length > 0) {
      await tx.invoiceItem.createMany({ data: itemRows(prepared, organizationId, invoice.id, currency) });
    }
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "invoice.created",
      entityType: "invoice",
      entityId: invoice.id,
      metadata: { clientId: client.id, currency },
    });
    return invoice;
  });
}

/** Replaces a draft's contents. Refused once the invoice has been issued. */
export async function updateInvoice(context: TenantContext, invoiceId: string, input: InvoiceInput): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "invoices:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const invoice = await loadInvoice(tx, organizationId, invoiceId);
    if (invoice.status !== "DRAFT") throw conflict("invoice_not_draft");
    // The currency was fixed when the draft was created.
    const prepared = prepare(input, invoice.currency);
    const client = await loadClient(tx, organizationId, input.clientId);

    await tx.invoiceItem.deleteMany({ where: { organizationId, invoiceId: invoice.id } });
    await tx.invoice.update({
      where: { organizationId_id: { organizationId, id: invoice.id } },
      data: { ...invoiceColumns(prepared, invoice.currency), clientId: client.id },
    });
    if (prepared.items.length > 0) {
      await tx.invoiceItem.createMany({ data: itemRows(prepared, organizationId, invoice.id, invoice.currency) });
    }
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "invoice.updated",
      entityType: "invoice",
      entityId: invoice.id,
      metadata: { clientId: client.id, lines: prepared.items.length },
    });
  });
}

/** Deletes a draft. A draft has no number and no payments, so nothing is lost but the draft. */
export async function deleteInvoice(context: TenantContext, invoiceId: string): Promise<void> {
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "invoices:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const invoice = await loadInvoice(tx, organizationId, invoiceId);
    if (invoice.status !== "DRAFT") throw conflict("invoice_not_draft");

    await tx.invoiceItem.deleteMany({ where: { organizationId, invoiceId: invoice.id } });
    await tx.invoice.delete({ where: { organizationId_id: { organizationId, id: invoice.id } } });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "invoice.deleted",
      entityType: "invoice",
      entityId: invoice.id,
      metadata: {},
    });
  });
}

/**
 * Issues a draft: assigns its number, snapshots the client, and fixes it.
 *
 * The figures are recomputed from the stored lines here rather than trusted
 * from the draft, so what is issued is what the lines add up to.
 */
export async function issueInvoice(context: TenantContext, invoiceId: string): Promise<{ number: string }> {
  return withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "invoices:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const invoice = await loadInvoice(tx, organizationId, invoiceId);
    if (invoice.status !== "DRAFT") throw conflict("invoice_not_draft");
    const client = await loadClient(tx, organizationId, invoice.clientId);

    const items = await tx.invoiceItem.findMany({ where: { organizationId, invoiceId: invoice.id }, orderBy: { position: "asc" } });
    const currency = invoice.currency;
    const result =
      items.length === 0
        ? null
        : calculateInvoice(
            items.map((item) => ({ quantityThousandths: quantityFromStored(item.quantity), unitPriceMinor: minor(item.unitPrice, currency) })),
            minor(invoice.discount, currency),
            invoice.taxRate === null ? null : rateFromStored(invoice.taxRate),
            currency,
          );
    if (!result || !result.ok || result.totals.total <= 0n || !invoice.issueDate || !invoice.dueDate) {
      throw conflict("invoice_not_issuable");
    }
    const { totals } = result;

    // The next number, taken atomically. The organization row is already
    // locked by this transaction; the increment is one statement regardless.
    const { nextInvoiceNumber } = await tx.organization.update({
      where: { id: organizationId },
      data: { nextInvoiceNumber: { increment: 1 } },
      select: { nextInvoiceNumber: true },
    });
    const number = formatInvoiceNumber(nextInvoiceNumber - 1, formatDate(invoice.issueDate));

    await tx.invoice.update({
      where: { organizationId_id: { organizationId, id: invoice.id } },
      data: {
        status: "ISSUED",
        number,
        issuedAt: new Date(),
        subtotal: toStored(totals.subtotal, currency),
        taxAmount: toStored(totals.tax, currency),
        total: toStored(totals.total, currency),
        // The client as they are now. Later edits to the client do not reach this invoice.
        clientName: client.name,
        clientCompany: client.companyName,
        clientEmail: client.email,
        clientAddress: client.billingAddress,
      },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "invoice.issued",
      entityType: "invoice",
      entityId: invoice.id,
      metadata: { number, currency, total: toStored(totals.total, currency) },
    });
    return { number };
  });
}

/** Voids an issued invoice that has nothing paid against it. Its number is kept. */
export async function voidInvoice(context: TenantContext, invoiceId: string, reason: string): Promise<void> {
  const voidReason = must(line(reason, 500, true));
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "invoices:manage")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const invoice = await loadInvoice(tx, organizationId, invoiceId);
    if (invoice.status === "PARTIALLY_PAID" || invoice.status === "PAID") throw conflict("invoice_has_payments");
    if (invoice.status !== "ISSUED") throw conflict("invoice_not_voidable");

    await tx.invoice.update({
      where: { organizationId_id: { organizationId, id: invoice.id } },
      data: { status: "VOID", voidedAt: new Date(), voidReason },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "invoice.voided",
      entityType: "invoice",
      entityId: invoice.id,
      // The number, not the reason: a reason is free text typed by a person.
      metadata: { number: invoice.number as string },
    });
  });
}

/**
 * Records a payment someone says was made. It is a statement entered by
 * hand: nothing here moves money or checks with a bank.
 *
 * The amount must be positive and at most the outstanding balance: there is
 * no overpayment. The balance is read and the payment written under the
 * organization lock, so two payments recorded at the same moment are
 * checked one after the other, the second against what the first left.
 */
export async function recordPayment(context: TenantContext, invoiceId: string, input: PaymentInput): Promise<{ id: string }> {
  if (!PAYMENT_METHODS.includes(input.method)) must(undefined);
  const paidOn = parseDate(input.paidOn);
  const reference = must(line(input.reference, 120));
  const notes = must(paragraph(input.notes, 1000));

  return withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "payments:record")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const invoice = await loadInvoice(tx, organizationId, invoiceId);
    if (invoice.status !== "ISSUED" && invoice.status !== "PARTIALLY_PAID") throw conflict("invoice_not_payable");

    // The currency is the invoice's. There is no input for another one.
    const currency = invoice.currency;
    const amount = parseAmount(input.amount, currency);
    if (amount === null || amount <= 0n) must(undefined);
    // Not before the invoice existed, and not in the future (a day's slack for time zones).
    const latest = new Date(Date.now() + 24 * 60 * 60 * 1000);
    if (paidOn < (invoice.issueDate as Date) || paidOn > latest) must(undefined);

    const total = minor(invoice.total, currency);
    const paid = minor(invoice.amountPaid, currency);
    if ((amount as bigint) > total - paid) throw conflict("payment_exceeds_balance");
    const nowPaid = paid + (amount as bigint);

    const payment = await tx.payment.create({
      data: {
        organizationId,
        invoiceId: invoice.id,
        currency,
        amount: toStored(amount as bigint, currency),
        paidOn,
        method: input.method,
        reference,
        notes,
        recordedByMemberId: actor.memberId,
      },
      select: { id: true },
    });
    await tx.invoice.update({
      where: { organizationId_id: { organizationId, id: invoice.id } },
      data: { amountPaid: toStored(nowPaid, currency), status: paymentStatus(nowPaid, total) },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "payment.recorded",
      entityType: "payment",
      entityId: payment.id,
      metadata: { invoiceId: invoice.id, currency, amount: toStored(amount as bigint, currency), method: input.method },
    });
    // Whoever raised the invoice learns that money was recorded against it, if they may still see finance.
    await notify(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      type: "PAYMENT_RECORDED",
      entityId: invoice.id,
      recipients: [invoice.createdByMemberId],
      title: `A payment was recorded on invoice ${invoice.number}`,
      body: `${await memberName(tx, organizationId, actor.memberId)} recorded ${displayMoney(amount as bigint, currency)}. The invoice is now ${invoiceStatusLabels[paymentStatus(nowPaid, total)].toLowerCase()}.`,
    });
    return payment;
  });
}

/**
 * Reverses a payment that was recorded by mistake. The payment row stays,
 * marked reversed with who, when and why; it stops counting towards the
 * invoice, whose balance and status move back accordingly. A reversal
 * cannot itself be undone: record the payment again if it was right.
 */
export async function reversePayment(context: TenantContext, invoiceId: string, paymentId: string, reason: string): Promise<void> {
  const reversalReason = must(line(reason, 500, true));
  await withOrganizationLock(context, async (tx, actor) => {
    if (!can(actor.role, "payments:record")) throw forbidden("insufficient_role");
    const organizationId = context.organization.id;
    const invoice = await loadInvoice(tx, organizationId, invoiceId);

    if (!isUuid(paymentId)) throw notFound("payment_not_found");
    const payment = await tx.payment.findUnique({ where: { organizationId_id: { organizationId, id: paymentId } } });
    // A payment of another invoice is not found here, like one that does not exist.
    if (!payment || payment.invoiceId !== invoice.id) throw notFound("payment_not_found");
    if (payment.reversedAt !== null) throw conflict("payment_already_reversed");

    const currency = invoice.currency;
    const total = minor(invoice.total, currency);
    const nowPaid = minor(invoice.amountPaid, currency) - minor(payment.amount, currency);

    await tx.payment.update({
      where: { organizationId_id: { organizationId, id: payment.id } },
      data: { reversedAt: new Date(), reversedByMemberId: actor.memberId, reversalReason },
    });
    await tx.invoice.update({
      where: { organizationId_id: { organizationId, id: invoice.id } },
      data: { amountPaid: toStored(nowPaid, currency), status: paymentStatus(nowPaid, total) },
    });
    await recordActivity(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      action: "payment.reversed",
      entityType: "payment",
      entityId: payment.id,
      metadata: { invoiceId: invoice.id, currency, amount: toStored(minor(payment.amount, currency), currency) },
    });
    await notify(tx, {
      organizationId,
      actorMemberId: actor.memberId,
      type: "PAYMENT_REVERSED",
      entityId: invoice.id,
      recipients: [invoice.createdByMemberId],
      title: `A payment was reversed on invoice ${invoice.number}`,
      body: `${await memberName(tx, organizationId, actor.memberId)} reversed a payment of ${displayMoney(minor(payment.amount, currency), currency)}. The invoice is now ${invoiceStatusLabels[paymentStatus(nowPaid, total)].toLowerCase()}.`,
    });
  });
}

export const INVOICE_VIEWS = [...INVOICE_STATUSES, "OUTSTANDING", "OVERDUE"] as const;
export type InvoiceView = (typeof INVOICE_VIEWS)[number];

export const INVOICE_SORTS = ["newest", "oldest", "due"] as const;
export type InvoiceSort = (typeof INVOICE_SORTS)[number];

/** Every order ends on the id, so pages never repeat or skip a row. */
const invoiceOrder = {
  newest: [{ createdAt: "desc" }, { id: "desc" }],
  oldest: [{ createdAt: "asc" }, { id: "asc" }],
  due: [{ dueDate: { sort: "asc", nulls: "last" } }, { id: "asc" }],
} as const;

export interface InvoiceFilter {
  search?: string;
  /** A status, or one of the two derived views. */
  view?: InvoiceView;
  clientId?: string;
  sort?: InvoiceSort;
  page?: number;
}

type ListRow = {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  clientId: string;
  clientName: string | null;
  currency: string;
  issueDate: Date | null;
  dueDate: Date | null;
  total: { toFixed(decimals: number): string };
  amountPaid: { toFixed(decimals: number): string };
  client: { name: string };
};

function toListItem(row: ListRow, today: string): InvoiceListItem {
  const total = minor(row.total, row.currency);
  const dueDate = row.dueDate ? formatDate(row.dueDate) : null;
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    overdue: isOverdue(row.status, dueDate, today),
    clientId: row.clientId,
    // The snapshot once issued; the live name while it is still a draft.
    clientName: row.clientName ?? row.client.name,
    issueDate: row.issueDate ? formatDate(row.issueDate) : null,
    dueDate,
    total: money(total, row.currency),
    outstanding: money(row.status === "VOID" || row.status === "DRAFT" ? 0n : total - minor(row.amountPaid, row.currency), row.currency),
  };
}

const listSelect = {
  id: true,
  number: true,
  status: true,
  clientId: true,
  clientName: true,
  currency: true,
  issueDate: true,
  dueDate: true,
  total: true,
  amountPaid: true,
  client: { select: { name: true } },
} as const;

export async function listInvoices(context: TenantContext, filter: InvoiceFilter = {}): Promise<InvoicePage> {
  assertTenantContext(context);
  requireView(context.role);
  const today = todayUtc();
  const search = searchTerm(filter.search);
  const view = filter.view && INVOICE_VIEWS.includes(filter.view) ? filter.view : undefined;

  const byView =
    view === "OUTSTANDING"
      ? { status: { in: ["ISSUED", "PARTIALLY_PAID"] as InvoiceStatus[] } }
      : view === "OVERDUE"
        ? { status: { in: ["ISSUED", "PARTIALLY_PAID"] as InvoiceStatus[] }, dueDate: { lt: parseDate(today) } }
        : view
          ? { status: view }
          : {};
  const where = {
    organizationId: context.organization.id,
    ...byView,
    ...(isUuid(filter.clientId) ? { clientId: filter.clientId } : {}),
    ...(search
      ? {
          OR: [
            { number: { contains: search, mode: "insensitive" as const } },
            { clientName: { contains: search, mode: "insensitive" as const } },
            { client: { name: { contains: search, mode: "insensitive" as const } } },
          ],
        }
      : {}),
  };

  const total = await db().invoice.count({ where });
  const { page, pageCount, skip } = pageOf(filter.page, total);
  const rows = await db().invoice.findMany({
    where,
    select: listSelect,
    orderBy: [...invoiceOrder[filter.sort && INVOICE_SORTS.includes(filter.sort) ? filter.sort : "newest"]],
    skip,
    take: FINANCE_PAGE_SIZE,
  });
  return { items: rows.map((row) => toListItem(row, today)), total, page, pageCount, pageSize: FINANCE_PAGE_SIZE };
}

export async function getInvoice(context: TenantContext, invoiceId: string): Promise<InvoiceDetail> {
  assertTenantContext(context);
  requireView(context.role);
  if (!isUuid(invoiceId)) throw notFound("invoice_not_found");
  const organizationId = context.organization.id;

  const row = await db().invoice.findUnique({
    where: { organizationId_id: { organizationId, id: invoiceId } },
    include: {
      client: { select: { name: true, companyName: true, email: true, billingAddress: true, archivedAt: true } },
      createdBy: { select: { user: { select: { name: true } } } },
      items: { orderBy: { position: "asc" } },
      payments: {
        orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }],
        include: {
          recordedBy: { select: { user: { select: { name: true } } } },
          reversedBy: { select: { user: { select: { name: true } } } },
        },
      },
    },
  });
  if (!row) throw notFound("invoice_not_found");

  const currency = row.currency;
  const issued = row.status !== "DRAFT";
  const canManage = can(context.role, "invoices:manage");
  const canRecordPayments = can(context.role, "payments:record");
  const allowed = invoiceActions(row.status);

  return {
    ...toListItem(row, todayUtc()),
    currency,
    // An issued invoice shows the client as they were when it was issued.
    clientCompany: issued ? row.clientCompany : row.client.companyName,
    clientEmail: issued ? row.clientEmail : row.client.email,
    clientAddress: issued ? row.clientAddress : row.client.billingAddress,
    clientArchived: row.client.archivedAt !== null,
    notes: row.notes,
    subtotal: storedMoney(row.subtotal, currency),
    discount: storedMoney(row.discount, currency),
    taxRate: row.taxRate === null ? null : formatRate(rateFromStored(row.taxRate)),
    tax: storedMoney(row.taxAmount, currency),
    amountPaid: storedMoney(row.amountPaid, currency),
    items: row.items.map((item) => ({
      position: item.position,
      description: item.description,
      quantity: formatQuantity(quantityFromStored(item.quantity)),
      unitPrice: storedMoney(item.unitPrice, currency),
      lineTotal: storedMoney(item.lineTotal, currency),
    })),
    payments: row.payments.map((payment) => ({
      id: payment.id,
      amount: storedMoney(payment.amount, currency),
      paidOn: formatDate(payment.paidOn),
      method: payment.method,
      reference: payment.reference,
      notes: payment.notes,
      recordedByName: payment.recordedBy.user.name,
      createdAt: payment.createdAt,
      reversed: payment.reversedAt !== null,
      reversedAt: payment.reversedAt,
      reversedByName: payment.reversedBy?.user.name ?? null,
      reversalReason: payment.reversalReason,
    })),
    createdByName: row.createdBy.user.name,
    createdAt: row.createdAt,
    issuedAt: row.issuedAt,
    voidedAt: row.voidedAt,
    voidReason: row.voidReason,
    actions: {
      edit: canManage && allowed.edit,
      remove: canManage && allowed.remove,
      issue: canManage && allowed.issue,
      void: canManage && allowed.void,
      recordPayment: canRecordPayments && allowed.recordPayment,
    },
    canManage,
    canRecordPayments,
  };
}

/** Whether `invoiceId` names an invoice the caller may see. For the proxy gate. */
export async function invoiceVisible(context: TenantContext, invoiceId: unknown): Promise<boolean> {
  assertTenantContext(context);
  if (!can(context.role, "finance:view") || !isUuid(invoiceId)) return false;
  const row = await db().invoice.findUnique({
    where: { organizationId_id: { organizationId: context.organization.id, id: invoiceId } },
    select: { id: true },
  });
  return row !== null;
}
