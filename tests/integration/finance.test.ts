import { randomUUID } from "node:crypto";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import * as activity from "@/server/audit/activity";
import { db } from "@/server/db/client";
import { DomainError, domainErrorReasons } from "@/server/errors";
import * as clientService from "@/server/finance/clients";
import * as expenseService from "@/server/finance/expenses";
import * as invoiceService from "@/server/finance/invoices";
import * as overviewService from "@/server/finance/overview";
import { changeMemberRole, removeMember, suspendMember } from "@/server/organizations/members";
import { updateOrganizationSettings } from "@/server/organizations/organizations";
import { ROLES } from "@/server/rbac/roles";
import type { TenantContext } from "@/server/tenant/context";

import { activityFor, addMember, contextFor, expectDomainError, outcomes, seedOrganization, type SeededOrganization } from "./support/tenancy";

/**
 * The finance services against real PostgreSQL: clients, invoices, payments,
 * expenses and the overview; who may do what; another organization's
 * records; and what happens when things happen at once.
 */

vi.mock("@/server/audit/activity", async (original) => {
  const actual = await original<typeof import("@/server/audit/activity")>();
  return { ...actual, recordActivity: vi.fn(actual.recordActivity) };
});

afterAll(async () => {
  await db().$disconnect();
});
afterEach(() => vi.mocked(activity.recordActivity).mockClear());

const { createClient, getClient, listClientOptions, listClients, setClientArchived, updateClient } = clientService;
const { createInvoice, deleteInvoice, getInvoice, issueInvoice, listInvoices, recordPayment, reversePayment, updateInvoice, voidInvoice } = invoiceService;
const {
  approveExpense,
  createCategory,
  createExpense,
  deleteExpense,
  getExpense,
  listCategories,
  listExpenses,
  markExpensePaid,
  rejectExpense,
  renameCategory,
  reopenExpense,
  setCategoryArchived,
  submitExpense,
  updateExpense,
} = expenseService;
const { getFinancialOverview } = overviewService;

const TODAY = new Date().toISOString().slice(0, 10);
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const clientInput = (overrides: Partial<clientService.ClientInput> = {}): clientService.ClientInput => ({
  name: `Client ${randomUUID().slice(0, 8)}`,
  companyName: "Acme Ltd",
  email: "billing@acme.example",
  phone: "+250 788 000 000",
  billingAddress: "1 Main Street\nKigali",
  notes: null,
  ...overrides,
});
const lines = [
  { description: "Design", quantity: "2", unitPrice: "19.99" },
  { description: "Consulting hours", quantity: "1.5", unitPrice: "100" },
  { description: "Stickers", quantity: "3", unitPrice: "0.10" },
];
const invoiceInput = (clientId: string, overrides: Partial<invoiceService.InvoiceInput> = {}): invoiceService.InvoiceInput => ({
  clientId,
  issueDate: TODAY,
  dueDate: daysFromNow(30),
  discount: "10.28",
  taxRate: "18",
  notes: "Thank you.",
  items: lines,
  ...overrides,
});
const payment = (amount: string, overrides: Partial<invoiceService.PaymentInput> = {}): invoiceService.PaymentInput => ({
  amount,
  paidOn: TODAY,
  method: "BANK_TRANSFER",
  reference: "REF-1",
  notes: null,
  ...overrides,
});

async function newClient(org: SeededOrganization, overrides: Partial<clientService.ClientInput> = {}) {
  return (await createClient(org.contexts.OWNER, clientInput(overrides))).id;
}
/** An issued invoice for 212.40 USD (subtotal 190.28, discount 10.28, 18% tax 32.40). */
async function issued(org: SeededOrganization, overrides: Partial<invoiceService.InvoiceInput> = {}) {
  const clientId = overrides.clientId ?? (await newClient(org));
  const { id } = await createInvoice(org.contexts.OWNER, invoiceInput(clientId, overrides));
  const { number } = await issueInvoice(org.contexts.OWNER, id);
  return { id, number, clientId };
}
const invoiceRow = (id: string) => db().invoice.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { position: "asc" } }, payments: true } });
const expenseRow = (id: string) => db().expense.findUniqueOrThrow({ where: { id } });
async function category(org: SeededOrganization, name = `Category ${randomUUID().slice(0, 8)}`) {
  return (await createCategory(org.contexts.OWNER, name)).id;
}
const expenseInput = (categoryId: string, overrides: Partial<expenseService.ExpenseInput> = {}): expenseService.ExpenseInput => ({
  title: "Taxi to client",
  description: null,
  vendor: "City Cabs",
  receiptReference: "R-123",
  amount: "25.50",
  categoryId,
  expenseDate: TODAY,
  ...overrides,
});
const financeState = async (organizationId: string) => ({
  clients: await db().client.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  invoices: await db().invoice.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  items: await db().invoiceItem.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  payments: await db().payment.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  categories: await db().expenseCategory.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  expenses: await db().expense.findMany({ where: { organizationId }, orderBy: { id: "asc" } }),
  nextNumber: (await db().organization.findUniqueOrThrow({ where: { id: organizationId } })).nextInvoiceNumber,
});

describe("clients", () => {
  it("owners and admins manage clients; managers read; employees have no access at all", async () => {
    const org = await seedOrganization();
    const id = await newClient(org);

    for (const role of ROLES) {
      const context = org.contexts[role];
      const manage = role === "OWNER" || role === "ADMIN";
      const view = role !== "EMPLOYEE";
      const writes = await outcomes([createClient(context, clientInput()), updateClient(context, id, clientInput({ name: `Edited by ${role}` }))]);
      const archive = [...(await outcomes([setClientArchived(context, id, true)])), ...(await outcomes([setClientArchived(context, id, false)]))];
      const reads = await outcomes([listClients(context), getClient(context, id), listClientOptions(context)]);

      expect([...writes, ...archive], role).toEqual(Array(4).fill(manage ? "ok" : "insufficient_role"));
      expect(reads, role).toEqual(Array(3).fill(view ? "ok" : "insufficient_role"));
      expect(await clientService.clientVisible(context, id)).toBe(view);
    }
  });

  it("stores tidied details, records the event without them, and validates email and phone", async () => {
    const org = await seedOrganization();
    const { id } = await createClient(org.contexts.ADMIN, clientInput({ name: "  Jane   Doe ", email: " jane@example.com ", notes: "Prefers email.  " }));

    expect(await db().client.findUniqueOrThrow({ where: { id } })).toMatchObject({
      name: "Jane Doe",
      email: "jane@example.com",
      notes: "Prefers email.",
      createdByMemberId: org.members.admin.memberId,
    });
    await updateClient(org.contexts.OWNER, id, clientInput({ name: "Jane Doe", email: "jane@example.com", notes: "Prefers email.", phone: null }));
    const trail = (await activityFor(org.id)).slice(-2);
    expect(trail.map((entry) => [entry.action, entry.metadata])).toEqual([
      ["client.created", {}],
      ["client.updated", { fields: ["phone"] }],
    ]);
    expect(JSON.stringify(trail)).not.toMatch(/Jane|example\.com|Prefers/);

    const bad: Partial<clientService.ClientInput>[] = [
      { name: "" },
      { name: "x".repeat(121) },
      { email: "not-an-email" },
      { email: "a@b" },
      { phone: "call me" },
      { phone: "1" },
      { billingAddress: "x".repeat(1001) },
      { name: "Nul\u0000" },
    ];
    for (const overrides of bad) await expectDomainError(createClient(org.contexts.OWNER, clientInput(overrides)), "invalid", "invalid_input");
    // A client needs no email, and two clients may share one.
    await expect(createClient(org.contexts.OWNER, clientInput({ email: null, phone: null, companyName: null, billingAddress: null }))).resolves.toBeDefined();
    await expect(createClient(org.contexts.OWNER, clientInput({ name: "Jane Doe", email: "jane@example.com" }))).resolves.toBeDefined();
  });

  it("searches, paginates, and keeps archived clients out of the default list and the picker", async () => {
    const org = await seedOrganization();
    await db().client.createMany({
      data: Array.from({ length: 30 }, (_, index) => ({ organizationId: org.id, name: `Bulk ${String(index).padStart(2, "0")}`, createdByMemberId: org.members.owner.memberId })),
    });
    const special = await newClient(org, { name: "Zebra 100% Trading", companyName: "Stripe_Co", email: "zebra@example.com" });
    const archived = await newClient(org, { name: "Old Customer" });
    await setClientArchived(org.contexts.OWNER, archived, true);

    const first = await listClients(org.contexts.MANAGER);
    expect(first).toMatchObject({ total: 31, page: 1, pageCount: 2, pageSize: 25 });
    expect(first.items).toHaveLength(25);
    expect((await listClients(org.contexts.MANAGER, { page: 2 })).items).toHaveLength(6);
    expect((await listClients(org.contexts.MANAGER, { page: 99 })).page).toBe(2);
    const find = async (search: string) => (await listClients(org.contexts.OWNER, { search })).items.map((item) => item.id);
    expect(await find("zebra")).toEqual([special]);
    expect(await find("STRIPE_")).toEqual([special]);
    expect(await find("zebra@")).toEqual([special]);
    expect(await find("100%")).toEqual([special]);
    expect(await find("%")).toEqual([special]);
    expect(await find("_")).toEqual([special]);
    expect((await listClients(org.contexts.OWNER, { archived: true })).items.map((item) => item.id)).toEqual([archived]);
    expect((await listClientOptions(org.contexts.OWNER)).map((option) => option.id)).not.toContain(archived);
  });

  it("an archived client takes no edit and no new invoice; existing invoices are untouched", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org, { name: "Before Archive" });
    const existing = await issued(org, { clientId });
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
    await setClientArchived(org.contexts.OWNER, clientId, true);

    await expectDomainError(updateClient(org.contexts.OWNER, clientId, clientInput()), "conflict", "client_archived");
    await expectDomainError(createInvoice(org.contexts.OWNER, invoiceInput(clientId)), "conflict", "client_archived");
    await expectDomainError(issueInvoice(org.contexts.OWNER, draft.id), "conflict", "client_archived");
    await expectDomainError(setClientArchived(org.contexts.OWNER, clientId, true), "conflict", "no_change");

    // The issued invoice still reads as it did, and can still be paid.
    expect(await getInvoice(org.contexts.OWNER, existing.id)).toMatchObject({ clientName: "Before Archive", clientArchived: true, status: "ISSUED" });
    await expect(recordPayment(org.contexts.OWNER, existing.id, payment("12.40"))).resolves.toBeDefined();
    await setClientArchived(org.contexts.OWNER, clientId, false);
    await expect(issueInvoice(org.contexts.OWNER, draft.id)).resolves.toBeDefined();
  });
});

describe("invoices: figures", () => {
  it("every figure is computed on the server, exactly", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const { id } = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));

    const row = await invoiceRow(id);
    expect(row).toMatchObject({ status: "DRAFT", number: null, currency: "USD" });
    expect([row.subtotal, row.discount, row.taxRate, row.taxAmount, row.total, row.amountPaid].map(String)).toEqual(["190.28", "10.28", "18", "32.4", "212.4", "0"]);
    expect(row.items.map((item) => [item.position, item.description, String(item.quantity), String(item.unitPrice), String(item.lineTotal)])).toEqual([
      [1, "Design", "2", "19.99", "39.98"],
      [2, "Consulting hours", "1.5", "100", "150"],
      [3, "Stickers", "3", "0.1", "0.3"],
    ]);
    const detail = await getInvoice(org.contexts.MANAGER, id);
    expect(detail).toMatchObject({
      subtotal: { amount: "190.28", currency: "USD" },
      discount: { amount: "10.28", currency: "USD" },
      taxRate: "18",
      tax: { amount: "32.40", currency: "USD" },
      total: { amount: "212.40", currency: "USD" },
      amountPaid: { amount: "0.00", currency: "USD" },
    });
    expect(detail.items[1]).toEqual({ position: 2, description: "Consulting hours", quantity: "1.5", unitPrice: { amount: "100.00", currency: "USD" }, lineTotal: { amount: "150.00", currency: "USD" } });
  });

  it("totals supplied by a client are not read: there is nowhere to put them", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const smuggled = {
      ...invoiceInput(clientId),
      subtotal: "1.00",
      total: "0.01",
      taxAmount: "0",
      amountPaid: "212.40",
      status: "PAID",
      number: "INV-2026-000001",
      currency: "JPY",
      organizationId: randomUUID(),
      items: lines.map((line) => ({ ...line, lineTotal: "0.01", total: "0.01" })),
    };

    const { id } = await createInvoice(org.contexts.OWNER, smuggled as never);
    const row = await invoiceRow(id);
    expect([String(row.subtotal), String(row.total), String(row.amountPaid), row.status, row.number, row.currency, row.organizationId]).toEqual([
      "190.28",
      "212.4",
      "0",
      "DRAFT",
      null,
      "USD",
      org.id,
    ]);
    expect(row.items.map((item) => String(item.lineTotal))).toEqual(["39.98", "150", "0.3"]);
  });

  it("refuses malformed or impossible figures without storing anything", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const line = (overrides: Record<string, string>) => [{ description: "Work", quantity: "1", unitPrice: "10", ...overrides }];
    const bad: Partial<invoiceService.InvoiceInput>[] = [
      { items: line({ quantity: "0" }) },
      { items: line({ quantity: "-1" }) },
      { items: line({ quantity: "1.2345" }) },
      { items: line({ quantity: "1e3" }) },
      { items: line({ unitPrice: "-5" }) },
      { items: line({ unitPrice: "10.005" }) },
      { items: line({ unitPrice: "1,000" }) },
      { items: line({ unitPrice: "NaN" }) },
      { items: line({ unitPrice: "99999999999" }) },
      { items: line({ description: " " }) },
      { items: line({ description: "x".repeat(501) }) },
      { items: line({}), discount: "10.01" }, // more than the subtotal
      { items: line({}), discount: "-1" },
      { items: line({}), taxRate: "100.001" },
      { items: line({}), taxRate: "eighteen" },
      { items: [], discount: "5" },
      { items: Array.from({ length: 101 }, () => line({})[0]!) },
      { issueDate: "2026-02-30" },
      { issueDate: TODAY, dueDate: daysFromNow(-1) },
      { notes: "x".repeat(2001) },
    ];
    for (const overrides of bad) {
      await expectDomainError(createInvoice(org.contexts.OWNER, invoiceInput(clientId, { discount: "0", taxRate: null, ...overrides })), "invalid", "invalid_input");
    }
    expect(await db().invoice.count({ where: { organizationId: org.id } })).toBe(0);
    // A draft may be started with nothing on it yet.
    await expect(createInvoice(org.contexts.OWNER, invoiceInput(clientId, { items: [], discount: null, taxRate: null, issueDate: null, dueDate: null }))).resolves.toBeDefined();
  });

  it("uses the organization's currency and its precision; whole-unit currencies take no decimals", async () => {
    const org = await seedOrganization();
    await updateOrganizationSettings(org.contexts.OWNER, { name: "Francs Ltd", brandColor: null, currency: "RWF", timezone: "UTC" });
    const clientId = await newClient(org);
    const rwf = (overrides: Partial<invoiceService.InvoiceInput>) =>
      invoiceInput(clientId, { items: [{ description: "Service", quantity: "2.5", unitPrice: "1001" }], discount: "2", taxRate: "18", ...overrides });

    await expectDomainError(createInvoice(org.contexts.OWNER, rwf({ items: [{ description: "S", quantity: "1", unitPrice: "1000.50" }] })), "invalid", "invalid_input");
    const { id } = await createInvoice(org.contexts.OWNER, rwf({}));
    // 2.5 x 1001 = 2502.5 -> 2503; less 2 = 2501; 18% = 450.18 -> 450; total 2951
    expect(await getInvoice(org.contexts.OWNER, id)).toMatchObject({
      currency: "RWF",
      subtotal: { amount: "2503", currency: "RWF" },
      tax: { amount: "450", currency: "RWF" },
      total: { amount: "2951", currency: "RWF" },
    });
    await issueInvoice(org.contexts.OWNER, id);
    await expectDomainError(recordPayment(org.contexts.OWNER, id, payment("100.50")), "invalid", "invalid_input");
    await expect(recordPayment(org.contexts.OWNER, id, payment("2951"))).resolves.toBeDefined();
    // The invoice keeps its currency if the organization changes its own later.
    await updateOrganizationSettings(org.contexts.OWNER, { name: "Francs Ltd", brandColor: null, currency: "USD", timezone: "UTC" });
    expect((await getInvoice(org.contexts.OWNER, id)).total).toEqual({ amount: "2951", currency: "RWF" });
  });
});

describe("invoices: lifecycle", () => {
  it("who may do what", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);

    for (const role of ROLES) {
      const context = org.contexts[role];
      const manage = role === "OWNER" || role === "ADMIN";
      const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
      const live = await issued(org, { clientId });
      const paid = await recordPayment(org.contexts.OWNER, live.id, payment("10"));

      const writes = await outcomes([
        createInvoice(context, invoiceInput(clientId)),
        updateInvoice(context, draft.id, invoiceInput(clientId, { notes: "Edited" })),
      ]);
      const more = [
        ...(await outcomes([recordPayment(context, live.id, payment("5"))])),
        ...(await outcomes([reversePayment(context, live.id, paid.id, "Entered twice")])),
        ...(await outcomes([issueInvoice(context, draft.id)])),
      ];
      const reads = await outcomes([listInvoices(context), getInvoice(context, live.id)]);

      expect([...writes, ...more], role).toEqual(Array(5).fill(manage ? "ok" : "insufficient_role"));
      expect(reads, role).toEqual(Array(2).fill(role === "EMPLOYEE" ? "insufficient_role" : "ok"));
      expect(await invoiceService.invoiceVisible(context, live.id)).toBe(role !== "EMPLOYEE");
      const detail = role === "EMPLOYEE" ? null : await getInvoice(context, live.id);
      if (detail) expect([detail.canManage, detail.canRecordPayments], role).toEqual([manage, manage]);
    }
  });

  it("a draft is edited freely, with its lines replaced and its figures recomputed", async () => {
    const org = await seedOrganization();
    const [first, second] = await Promise.all([newClient(org), newClient(org)]);
    const { id } = await createInvoice(org.contexts.OWNER, invoiceInput(first));

    await updateInvoice(org.contexts.ADMIN, id, invoiceInput(second, { items: [{ description: "Only line", quantity: "4", unitPrice: "25" }], discount: null, taxRate: null }));

    const row = await invoiceRow(id);
    expect([row.clientId, String(row.subtotal), String(row.discount), row.taxRate, String(row.total)]).toEqual([second, "100", "0", null, "100"]);
    expect(row.items.map((item) => item.description)).toEqual(["Only line"]);
    expect((await activityFor(org.id)).at(-1)).toMatchObject({ action: "invoice.updated", metadata: { clientId: second, lines: 1 } });
  });

  it("issuing assigns the next number, snapshots the client and fixes the invoice", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org, { name: "Original Name", companyName: "Original Co", email: "old@example.com", billingAddress: "Old Street" });
    const { id } = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));

    const { number } = await issueInvoice(org.contexts.ADMIN, id);

    expect(number).toBe(`INV-${TODAY.slice(0, 4)}-000001`);
    expect(await invoiceRow(id)).toMatchObject({ status: "ISSUED", number, clientName: "Original Name", clientCompany: "Original Co", clientEmail: "old@example.com", clientAddress: "Old Street" });
    expect((await activityFor(org.id)).at(-1)).toEqual({
      action: "invoice.issued",
      actorMemberId: org.members.admin.memberId,
      entityType: "invoice",
      entityId: id,
      metadata: { number, currency: "USD", total: "212.40" },
    });

    // The client changes afterwards; the invoice does not.
    await updateClient(org.contexts.OWNER, clientId, clientInput({ name: "New Name", companyName: "New Co", email: "new@example.com", billingAddress: "New Street" }));
    expect(await getInvoice(org.contexts.OWNER, id)).toMatchObject({ clientName: "Original Name", clientCompany: "Original Co", clientEmail: "old@example.com", clientAddress: "Old Street" });
    // An unissued draft for the same client shows the client as they are now.
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
    expect((await getInvoice(org.contexts.OWNER, draft.id)).clientName).toBe("New Name");
  });

  it("an issued invoice cannot be edited, deleted or issued again", async () => {
    const org = await seedOrganization();
    const { id, clientId } = await issued(org);
    const before = await invoiceRow(id);

    await expectDomainError(updateInvoice(org.contexts.OWNER, id, invoiceInput(clientId, { discount: "190.28", taxRate: null })), "conflict", "invoice_not_draft");
    await expectDomainError(deleteInvoice(org.contexts.OWNER, id), "conflict", "invoice_not_draft");
    await expectDomainError(issueInvoice(org.contexts.OWNER, id), "conflict", "invoice_not_draft");
    // Straight to the table, past the service: the database refuses as well.
    await expect(db().invoice.update({ where: { id }, data: { total: "1.00", subtotal: "1.00", discount: "0", taxAmount: "0", taxRate: null } })).rejects.toThrow();
    await expect(db().invoiceItem.updateMany({ where: { invoiceId: id }, data: { unitPrice: "0.01" } })).rejects.toThrow();

    expect(await invoiceRow(id)).toEqual(before);
  });

  it("an invoice needs lines, a positive total and both dates to be issued", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const make = async (overrides: Partial<invoiceService.InvoiceInput>) => (await createInvoice(org.contexts.OWNER, invoiceInput(clientId, overrides))).id;

    for (const overrides of [
      { items: [], discount: null, taxRate: null },
      { discount: "190.28", taxRate: "18" }, // total of zero
      { issueDate: null },
      { dueDate: null },
    ]) {
      await expectDomainError(issueInvoice(org.contexts.OWNER, await make(overrides)), "conflict", "invoice_not_issuable");
    }
    expect(await db().invoice.count({ where: { organizationId: org.id, status: { not: "DRAFT" } } })).toBe(0);
    // No number was consumed by the refusals.
    expect((await financeState(org.id)).nextNumber).toBe(1);
  });

  it("a deleted draft leaves no gap; a voided invoice keeps its number and it is never reused", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
    await deleteInvoice(org.contexts.OWNER, draft.id);
    expect(await db().invoice.findUnique({ where: { id: draft.id } })).toBeNull();
    expect(await db().invoiceItem.count({ where: { invoiceId: draft.id } })).toBe(0);

    const first = await issued(org, { clientId });
    await voidInvoice(org.contexts.OWNER, first.id, "Wrong client");
    const second = await issued(org, { clientId });
    const third = await issued(org, { clientId });

    expect([first.number, second.number, third.number].map((number) => number.slice(-6))).toEqual(["000001", "000002", "000003"]);
    expect(await invoiceRow(first.id)).toMatchObject({ status: "VOID", number: first.number, voidReason: "Wrong client" });
    const voided = (await activityFor(org.id)).find((entry) => entry.action === "invoice.voided");
    expect(voided?.metadata).toEqual({ number: first.number });
    expect(JSON.stringify(voided)).not.toContain("Wrong client");
  });

  it("voiding needs a reason and an invoice with nothing paid against it; a void invoice allows nothing", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
    const partly = await issued(org, { clientId });
    const paidPayment = await recordPayment(org.contexts.OWNER, partly.id, payment("100"));
    const full = await issued(org, { clientId });
    await recordPayment(org.contexts.OWNER, full.id, payment("212.40"));

    await expectDomainError(voidInvoice(org.contexts.OWNER, partly.id, "  "), "invalid", "invalid_input");
    await expectDomainError(voidInvoice(org.contexts.OWNER, draft.id, "Mistake"), "conflict", "invoice_not_voidable");
    await expectDomainError(voidInvoice(org.contexts.OWNER, partly.id, "Mistake"), "conflict", "invoice_has_payments");
    await expectDomainError(voidInvoice(org.contexts.OWNER, full.id, "Mistake"), "conflict", "invoice_has_payments");
    await expectDomainError(voidInvoice(org.contexts.MANAGER, partly.id, "Mistake"), "forbidden", "insufficient_role");

    // The documented correction: reverse the payment, then void.
    await reversePayment(org.contexts.OWNER, partly.id, paidPayment.id, "Recorded against the wrong invoice");
    await voidInvoice(org.contexts.ADMIN, partly.id, "Issued in error");
    expect(await invoiceRow(partly.id)).toMatchObject({ status: "VOID" });
    const afterVoid = await outcomes([
      voidInvoice(org.contexts.OWNER, partly.id, "Again"),
      recordPayment(org.contexts.OWNER, partly.id, payment("1")),
      updateInvoice(org.contexts.OWNER, partly.id, invoiceInput(clientId)),
      deleteInvoice(org.contexts.OWNER, partly.id),
      issueInvoice(org.contexts.OWNER, partly.id),
    ]);
    expect(afterVoid).toEqual(["invoice_not_voidable", "invoice_not_payable", "invoice_not_draft", "invoice_not_draft", "invoice_not_draft"]);
  });

  it("lists with search, status and derived views, a client filter and pagination; overdue is derived", async () => {
    const org = await seedOrganization();
    const [acme, zenith] = await Promise.all([newClient(org, { name: "Acme Corp" }), newClient(org, { name: "Zenith GmbH" })]);
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(acme));
    const current = await issued(org, { clientId: acme });
    const late = await issued(org, { clientId: zenith, issueDate: daysFromNow(-40), dueDate: daysFromNow(-10) });
    const settled = await issued(org, { clientId: zenith, issueDate: daysFromNow(-40), dueDate: daysFromNow(-10) });
    await recordPayment(org.contexts.OWNER, settled.id, payment("212.40"));
    const partlyLate = await issued(org, { clientId: acme, issueDate: daysFromNow(-40), dueDate: daysFromNow(-1) });
    await recordPayment(org.contexts.OWNER, partlyLate.id, payment("12.40"));
    const ids = async (filter: invoiceService.InvoiceFilter) => (await listInvoices(org.contexts.MANAGER, filter)).items.map((item) => item.id).sort();

    expect(await ids({})).toEqual([draft.id, current.id, late.id, settled.id, partlyLate.id].sort());
    expect(await ids({ view: "DRAFT" })).toEqual([draft.id]);
    expect(await ids({ view: "PAID" })).toEqual([settled.id]);
    expect(await ids({ view: "OUTSTANDING" })).toEqual([current.id, late.id, partlyLate.id].sort());
    // Overdue: owed and past due. A paid invoice past its due date is not overdue.
    expect(await ids({ view: "OVERDUE" })).toEqual([late.id, partlyLate.id].sort());
    expect(await ids({ clientId: zenith })).toEqual([late.id, settled.id].sort());
    expect(await ids({ search: "zenith" })).toEqual([late.id, settled.id].sort());
    expect(await ids({ search: current.number })).toEqual([current.id]);
    expect(await ids({ search: "%" })).toEqual([]);
    expect(await ids({ view: "NOPE" as never, clientId: "'; DROP TABLE invoices;--" })).toHaveLength(5);

    const listed = (await listInvoices(org.contexts.OWNER)).items;
    const byId = Object.fromEntries(listed.map((item) => [item.id, item]));
    expect(byId[late.id]).toMatchObject({ overdue: true, status: "ISSUED", outstanding: { amount: "212.40", currency: "USD" } });
    expect(byId[partlyLate.id]).toMatchObject({ overdue: true, status: "PARTIALLY_PAID", outstanding: { amount: "200.00", currency: "USD" } });
    expect(byId[settled.id]).toMatchObject({ overdue: false, status: "PAID", outstanding: { amount: "0.00", currency: "USD" } });
    expect(byId[current.id]).toMatchObject({ overdue: false });
    expect(byId[draft.id]).toMatchObject({ overdue: false, number: null, outstanding: { amount: "0.00", currency: "USD" } });
  });
});

describe("payments", () => {
  it("partial and full payments move the balance and the status", async () => {
    const org = await seedOrganization();
    const { id } = await issued(org);

    const first = await recordPayment(org.contexts.OWNER, id, payment("100", { method: "CASH", reference: null }));
    expect(await getInvoice(org.contexts.OWNER, id)).toMatchObject({ status: "PARTIALLY_PAID", amountPaid: { amount: "100.00" }, outstanding: { amount: "112.40" } });
    await recordPayment(org.contexts.ADMIN, id, payment("112.40"));
    const detail = await getInvoice(org.contexts.OWNER, id);

    expect(detail).toMatchObject({ status: "PAID", amountPaid: { amount: "212.40" }, outstanding: { amount: "0.00" } });
    expect(detail.payments.map((item) => [item.amount.amount, item.method, item.recordedByName, item.reversed])).toEqual([
      ["100.00", "CASH", org.contexts.OWNER.user.name, false],
      ["112.40", "BANK_TRANSFER", org.contexts.ADMIN.user.name, false],
    ]);
    expect(detail.actions).toMatchObject({ recordPayment: false, void: false, edit: false });
    expect((await activityFor(org.id)).find((entry) => entry.entityId === first.id)).toEqual({
      action: "payment.recorded",
      actorMemberId: org.members.owner.memberId,
      entityType: "payment",
      entityId: first.id,
      metadata: { invoiceId: id, currency: "USD", amount: "100.00", method: "CASH" },
    });
  });

  it("refuses zero, negative, malformed, excessive and overpaying amounts", async () => {
    const org = await seedOrganization();
    const { id } = await issued(org);
    const pay = (amount: string, overrides: Partial<invoiceService.PaymentInput> = {}) => recordPayment(org.contexts.OWNER, id, payment(amount, overrides));

    for (const amount of ["0", "0.00", "-5", "abc", "", "1e2", "10.005", "1,000", "99999999999"]) await expectDomainError(pay(amount), "invalid", "invalid_input");
    await expectDomainError(pay("212.41"), "conflict", "payment_exceeds_balance");
    await expectDomainError(pay("9999999999.99"), "conflict", "payment_exceeds_balance");
    await pay("200");
    await expectDomainError(pay("12.41"), "conflict", "payment_exceeds_balance");
    await expectDomainError(pay("10", { method: "BITCOIN" as never }), "invalid", "invalid_input");
    await expectDomainError(pay("10", { paidOn: "2026-02-30" }), "invalid", "invalid_input");
    await expectDomainError(pay("10", { paidOn: daysFromNow(-365) }), "invalid", "invalid_input"); // before the invoice was issued
    await expectDomainError(pay("10", { paidOn: daysFromNow(30) }), "invalid", "invalid_input"); // in the future
    await expectDomainError(pay("10", { reference: "x".repeat(121) }), "invalid", "invalid_input");

    expect(await invoiceRow(id)).toMatchObject({ status: "PARTIALLY_PAID" });
    expect((await invoiceRow(id)).payments).toHaveLength(1);
  });

  it("a payment is always in the invoice's currency: a currency in the input is not read", async () => {
    const org = await seedOrganization();
    const { id } = await issued(org);
    const created = await recordPayment(org.contexts.OWNER, id, { ...payment("50"), currency: "EUR", invoiceId: randomUUID(), organizationId: randomUUID(), recordedByMemberId: org.members.employee.memberId } as never);

    expect(await db().payment.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
      currency: "USD",
      invoiceId: id,
      organizationId: org.id,
      recordedByMemberId: org.members.owner.memberId,
    });
  });

  it("only issued invoices with a balance take payments", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
    const paid = await issued(org, { clientId });
    await recordPayment(org.contexts.OWNER, paid.id, payment("212.40"));

    await expectDomainError(recordPayment(org.contexts.OWNER, draft.id, payment("10")), "conflict", "invoice_not_payable");
    await expectDomainError(recordPayment(org.contexts.OWNER, paid.id, payment("0.01")), "conflict", "invoice_not_payable");
    await expectDomainError(recordPayment(org.contexts.OWNER, randomUUID(), payment("10")), "not_found", "invoice_not_found");
  });

  it("a reversal keeps the payment, restores the balance, and is final", async () => {
    const org = await seedOrganization();
    const { id } = await issued(org);
    const [first, second] = [await recordPayment(org.contexts.OWNER, id, payment("100")), await recordPayment(org.contexts.OWNER, id, payment("112.40"))];
    expect((await invoiceRow(id)).status).toBe("PAID");

    await expectDomainError(reversePayment(org.contexts.OWNER, id, second.id, " "), "invalid", "invalid_input");
    await reversePayment(org.contexts.ADMIN, id, second.id, "Bank returned it");

    const detail = await getInvoice(org.contexts.OWNER, id);
    expect(detail).toMatchObject({ status: "PARTIALLY_PAID", amountPaid: { amount: "100.00" }, outstanding: { amount: "112.40" } });
    expect(detail.payments.map((item) => [item.id, item.reversed, item.reversalReason, item.reversedByName])).toEqual([
      [first.id, false, null, null],
      [second.id, true, "Bank returned it", org.contexts.ADMIN.user.name],
    ]);
    const entry = (await activityFor(org.id)).at(-1);
    expect(entry).toMatchObject({ action: "payment.reversed", entityId: second.id, metadata: { invoiceId: id, currency: "USD", amount: "112.40" } });
    expect(JSON.stringify(entry)).not.toContain("Bank returned");

    await expectDomainError(reversePayment(org.contexts.OWNER, id, second.id, "Again"), "conflict", "payment_already_reversed");
    // The balance is available again, and reversing the other brings it back to issued.
    await recordPayment(org.contexts.OWNER, id, payment("112.40"));
    await reversePayment(org.contexts.OWNER, id, first.id, "Duplicate");
    expect(await invoiceRow(id)).toMatchObject({ status: "PARTIALLY_PAID" });
    expect(String((await invoiceRow(id)).amountPaid)).toBe("112.4");
    // Payments are never edited or deleted, by anyone.
    await expect(db().payment.update({ where: { id: first.id }, data: { amount: "1.00" } })).rejects.toThrow();
    await expect(db().payment.delete({ where: { id: first.id } })).rejects.toThrow();
  });

  it("a payment is only reachable through its own invoice", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const [one, two] = [await issued(org, { clientId }), await issued(org, { clientId })];
    const paid = await recordPayment(org.contexts.OWNER, one.id, payment("50"));

    await expectDomainError(reversePayment(org.contexts.OWNER, two.id, paid.id, "Wrong invoice"), "not_found", "payment_not_found");
    await expectDomainError(reversePayment(org.contexts.OWNER, one.id, randomUUID(), "x"), "not_found", "payment_not_found");
    await expectDomainError(reversePayment(org.contexts.OWNER, one.id, "not-an-id", "x"), "not_found", "payment_not_found");
    expect((await db().payment.findUniqueOrThrow({ where: { id: paid.id } })).reversedAt).toBeNull();
  });
});

describe("expense categories", () => {
  it("owners and admins manage them; everyone can list the ones in use", async () => {
    const org = await seedOrganization();
    const id = await category(org, "Travel");

    for (const role of ROLES) {
      const context = org.contexts[role];
      const manage = role === "OWNER" || role === "ADMIN";
      const results = [
        ...(await outcomes([createCategory(context, `New by ${role}`)])),
        ...(await outcomes([renameCategory(context, id, `Travel ${role}`)])),
        ...(await outcomes([setCategoryArchived(context, id, true)])),
        ...(await outcomes([setCategoryArchived(context, id, false)])),
      ];
      expect(results, role).toEqual(Array(4).fill(manage ? "ok" : "insufficient_role"));
      expect((await listCategories(context)).map((item) => item.id)).toContain(id);
    }
  });

  it("names are unique ignoring case; an archived category is kept on old expenses and refused for new ones", async () => {
    const org = await seedOrganization();
    const travel = await category(org, "Travel");
    const meals = await category(org, "Meals");
    const { id: expenseId } = await createExpense(org.contexts.EMPLOYEE, expenseInput(travel));

    for (const name of ["Travel", "TRAVEL", "  travel "]) await expectDomainError(createCategory(org.contexts.OWNER, name), "conflict", "expense_category_name_taken");
    await expectDomainError(renameCategory(org.contexts.OWNER, meals, "travel"), "conflict", "expense_category_name_taken");
    await expectDomainError(createCategory(org.contexts.OWNER, " "), "invalid", "invalid_input");
    await expectDomainError(createCategory(org.contexts.OWNER, "x".repeat(81)), "invalid", "invalid_input");

    await setCategoryArchived(org.contexts.ADMIN, travel, true);
    await expectDomainError(createExpense(org.contexts.EMPLOYEE, expenseInput(travel)), "conflict", "expense_category_archived");
    await expectDomainError(renameCategory(org.contexts.OWNER, travel, "Trips"), "conflict", "expense_category_archived");
    expect((await listCategories(org.contexts.EMPLOYEE)).map((item) => item.id)).toEqual([meals]);
    expect((await listCategories(org.contexts.OWNER, { includeArchived: true })).find((item) => item.id === travel)).toMatchObject({ archived: true, expenseCount: 1 });
    // The existing expense keeps its category, can still be edited with it, and can move away from it.
    expect(await getExpense(org.contexts.EMPLOYEE, expenseId)).toMatchObject({ categoryName: "Travel", categoryArchived: true });
    await expect(updateExpense(org.contexts.EMPLOYEE, expenseId, expenseInput(travel, { title: "Edited" }))).resolves.toBeUndefined();
    await expect(updateExpense(org.contexts.EMPLOYEE, expenseId, expenseInput(meals))).resolves.toBeUndefined();
    await expectDomainError(updateExpense(org.contexts.EMPLOYEE, expenseId, expenseInput(travel)), "conflict", "expense_category_archived");
    // There is no deleting a category: the database would refuse it for one in use.
    await expect(db().expenseCategory.delete({ where: { id: meals } })).rejects.toThrow();
  });
});

describe("expenses", () => {
  async function filed(org: SeededOrganization, role: "OWNER" | "ADMIN" | "MANAGER" | "EMPLOYEE" = "EMPLOYEE", submit = true) {
    const categoryId = await category(org);
    const { id } = await createExpense(org.contexts[role], expenseInput(categoryId));
    if (submit) await submitExpense(org.contexts[role], id);
    return { id, categoryId };
  }

  it("everyone files their own; it belongs to whoever created it, in the organization's currency", async () => {
    const org = await seedOrganization();
    const categoryId = await category(org);
    for (const role of ROLES) {
      const smuggled = { ...expenseInput(categoryId), submittedByMemberId: org.members.owner.memberId, status: "PAID", currency: "EUR", reviewerMemberId: org.members.owner.memberId, organizationId: randomUUID() };
      const { id } = await createExpense(org.contexts[role], smuggled as never);
      expect(await expenseRow(id), role).toMatchObject({
        submittedByMemberId: org.contexts[role].membership.id,
        status: "DRAFT",
        currency: "USD",
        reviewerMemberId: null,
        organizationId: org.id,
      });
      expect(String((await expenseRow(id)).amount)).toBe("25.5");
    }
  });

  it("refuses invalid amounts, dates, text and categories", async () => {
    const [org, other] = await Promise.all([seedOrganization(), seedOrganization()]);
    const categoryId = await category(org);
    const foreignCategory = await category(other);
    const bad: Partial<expenseService.ExpenseInput>[] = [
      { amount: "0" },
      { amount: "-1" },
      { amount: "10.005" },
      { amount: "ten" },
      { title: " " },
      { title: "x".repeat(161) },
      { expenseDate: "2026-13-01" },
      { vendor: "x".repeat(161) },
      { description: "x".repeat(2001) },
    ];
    for (const overrides of bad) await expectDomainError(createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId, overrides)), "invalid", "invalid_input");
    for (const id of [foreignCategory, randomUUID(), "not-an-id"]) {
      await expectDomainError(createExpense(org.contexts.EMPLOYEE, expenseInput(id)), "not_found", "expense_category_not_found");
    }
    expect(await db().expense.count({ where: { organizationId: org.id } })).toBe(0);
  });

  it("an employee sees only their own; owners, admins and managers see everyone's", async () => {
    const org = await seedOrganization();
    const colleague = await addMember(org.id, "EMPLOYEE");
    const colleagueContext = await contextFor(colleague, org.slug);
    const mine = await filed(org, "EMPLOYEE");
    const theirs = await filed(org, "MANAGER");

    for (const context of [org.contexts.EMPLOYEE, colleagueContext]) {
      const own = context === org.contexts.EMPLOYEE ? [mine.id] : [];
      expect((await listExpenses(context)).items.map((item) => item.id)).toEqual(own);
      // Asking for everyone's changes nothing.
      const all = await listExpenses(context, { scope: "all" });
      expect([all.items.map((item) => item.id), all.seesAll]).toEqual([own, false]);
      await expectDomainError(getExpense(context, theirs.id), "not_found", "expense_not_found");
      expect(await expenseService.expenseVisible(context, theirs.id)).toBe(false);
    }
    await expectDomainError(getExpense(colleagueContext, mine.id), "not_found", "expense_not_found");
    expect(await expenseService.expenseVisible(org.contexts.EMPLOYEE, mine.id)).toBe(true);

    for (const role of ["OWNER", "ADMIN", "MANAGER"] as const) {
      const all = await listExpenses(org.contexts[role], { scope: "all" });
      expect(all.items.map((item) => item.id).sort(), role).toEqual([mine.id, theirs.id].sort());
      expect(all.seesAll).toBe(true);
      await expect(getExpense(org.contexts[role], mine.id)).resolves.toMatchObject({ mine: false });
    }
    // "Mine" is the default for everyone.
    expect((await listExpenses(org.contexts.MANAGER)).items.map((item) => item.id)).toEqual([theirs.id]);
  });

  it("another person's expense is not found for an employee, whatever they try to do with it", async () => {
    const org = await seedOrganization();
    const theirs = await filed(org, "MANAGER", false);
    const before = await expenseRow(theirs.id);
    const employee = org.contexts.EMPLOYEE;

    const results = await outcomes([
      updateExpense(employee, theirs.id, expenseInput(theirs.categoryId, { amount: "9999" })),
      deleteExpense(employee, theirs.id),
      submitExpense(employee, theirs.id),
      approveExpense(employee, theirs.id),
      rejectExpense(employee, theirs.id, "No"),
      markExpensePaid(employee, theirs.id),
      reopenExpense(employee, theirs.id),
    ]);
    expect(results).toEqual(Array(7).fill("expense_not_found"));
    expect(await expenseRow(theirs.id)).toEqual(before);
  });

  it("only its owner edits, deletes and submits a draft: not their manager, not an owner", async () => {
    const org = await seedOrganization();
    const draft = await filed(org, "EMPLOYEE", false);

    for (const role of ["OWNER", "ADMIN", "MANAGER"] as const) {
      const results = await outcomes([
        updateExpense(org.contexts[role], draft.id, expenseInput(draft.categoryId, { amount: "1" })),
        deleteExpense(org.contexts[role], draft.id),
        submitExpense(org.contexts[role], draft.id),
      ]);
      expect(results, role).toEqual(Array(3).fill("insufficient_role"));
    }
    await updateExpense(org.contexts.EMPLOYEE, draft.id, expenseInput(draft.categoryId, { amount: "30", title: "Edited" }));
    expect(await expenseRow(draft.id)).toMatchObject({ title: "Edited", status: "DRAFT" });
    await deleteExpense(org.contexts.EMPLOYEE, draft.id);
    expect(await db().expense.findUnique({ where: { id: draft.id } })).toBeNull();
  });

  it("owners, admins and managers approve other people's expenses; nobody approves or rejects their own", async () => {
    const org = await seedOrganization();

    for (const role of ["OWNER", "ADMIN", "MANAGER"] as const) {
      const own = await filed(org, role);
      await expectDomainError(approveExpense(org.contexts[role], own.id), "forbidden", "self_review");
      await expectDomainError(rejectExpense(org.contexts[role], own.id, "No"), "forbidden", "self_review");
      expect(await expenseRow(own.id)).toMatchObject({ status: "SUBMITTED", reviewerMemberId: null });

      const someoneElses = await filed(org, "EMPLOYEE");
      await approveExpense(org.contexts[role], someoneElses.id);
      expect(await expenseRow(someoneElses.id)).toMatchObject({ status: "APPROVED", reviewerMemberId: org.contexts[role].membership.id });
    }
    // An employee cannot approve anyone's: their own is refused on role, another's is not even visible.
    const mine = await filed(org, "EMPLOYEE");
    await expectDomainError(approveExpense(org.contexts.EMPLOYEE, mine.id), "forbidden", "insufficient_role");
    // The owner's own expense needs someone else, and a manager will do.
    const owners = await filed(org, "OWNER");
    await approveExpense(org.contexts.MANAGER, owners.id);
    expect(await getExpense(org.contexts.OWNER, owners.id)).toMatchObject({ status: "APPROVED", reviewerName: org.contexts.MANAGER.user.name });
    // The database holds the same rule: assigning the submitter as reviewer directly is refused.
    await expect(
      db().expense.update({ where: { id: mine.id }, data: { status: "APPROVED", reviewerMemberId: org.members.employee.memberId, reviewedAt: new Date() } }),
    ).rejects.toThrow();
  });

  it("follows the lifecycle: submit, reject with a reason, reopen, correct, resubmit, approve, pay", async () => {
    const org = await seedOrganization();
    const { id, categoryId } = await filed(org, "EMPLOYEE", false);
    const employee = org.contexts.EMPLOYEE;

    await submitExpense(employee, id);
    // Once submitted it cannot be edited, deleted or submitted again.
    expect(await outcomes([updateExpense(employee, id, expenseInput(categoryId, { amount: "999" })), deleteExpense(employee, id), submitExpense(employee, id)])).toEqual(
      Array(3).fill("expense_wrong_status"),
    );
    await expectDomainError(rejectExpense(org.contexts.MANAGER, id, "   "), "invalid", "invalid_input");
    await expectDomainError(markExpensePaid(org.contexts.OWNER, id), "conflict", "expense_wrong_status");

    await rejectExpense(org.contexts.MANAGER, id, "Receipt is missing");
    expect(await getExpense(employee, id)).toMatchObject({ status: "REJECTED", rejectionReason: "Receipt is missing", reviewerName: org.contexts.MANAGER.user.name });
    // A rejected expense is not edited in place and not approved: it is reopened.
    await expectDomainError(updateExpense(employee, id, expenseInput(categoryId)), "conflict", "expense_wrong_status");
    await expectDomainError(approveExpense(org.contexts.OWNER, id), "conflict", "expense_wrong_status");
    await expectDomainError(reopenExpense(org.contexts.OWNER, id), "forbidden", "insufficient_role");

    await reopenExpense(employee, id);
    expect(await expenseRow(id)).toMatchObject({ status: "DRAFT", reviewerMemberId: null, reviewedAt: null, rejectionReason: null, submittedAt: null });
    await updateExpense(employee, id, expenseInput(categoryId, { receiptReference: "R-999", amount: "27.00" }));
    await submitExpense(employee, id);
    await approveExpense(org.contexts.ADMIN, id);
    // Approved: no more edits, no second review, and only owners and admins pay.
    expect(await outcomes([updateExpense(employee, id, expenseInput(categoryId)), rejectExpense(org.contexts.MANAGER, id, "Late"), approveExpense(org.contexts.OWNER, id)])).toEqual(
      Array(3).fill("expense_wrong_status"),
    );
    await expectDomainError(markExpensePaid(org.contexts.MANAGER, id), "forbidden", "insufficient_role");
    await expectDomainError(markExpensePaid(employee, id), "forbidden", "insufficient_role");
    await markExpensePaid(org.contexts.OWNER, id);

    expect(await getExpense(employee, id)).toMatchObject({ status: "PAID", paidByName: org.contexts.OWNER.user.name, amount: { amount: "27.00", currency: "USD" } });
    expect(Object.values((await getExpense(org.contexts.OWNER, id)).actions).some(Boolean)).toBe(false);
    const trail = (await activityFor(org.id)).filter((entry) => entry.entityId === id);
    expect(trail.map((entry) => entry.action)).toEqual([
      "expense.created",
      "expense.submitted",
      "expense.rejected",
      "expense.reopened",
      "expense.updated",
      "expense.submitted",
      "expense.approved",
      "expense.paid",
    ]);
    expect(JSON.stringify(trail)).not.toMatch(/Receipt is missing|Taxi|City Cabs|R-999/);
  });

  it("a paid expense cannot change, through the services or directly", async () => {
    const org = await seedOrganization();
    const { id, categoryId } = await filed(org, "EMPLOYEE");
    await approveExpense(org.contexts.MANAGER, id);
    await markExpensePaid(org.contexts.ADMIN, id);
    const before = await expenseRow(id);

    const results = await outcomes([
      updateExpense(org.contexts.EMPLOYEE, id, expenseInput(categoryId, { amount: "1" })),
      deleteExpense(org.contexts.EMPLOYEE, id),
      submitExpense(org.contexts.EMPLOYEE, id),
      reopenExpense(org.contexts.EMPLOYEE, id),
      approveExpense(org.contexts.OWNER, id),
      rejectExpense(org.contexts.OWNER, id, "Too late"),
      markExpensePaid(org.contexts.OWNER, id),
    ]);
    expect(results).toEqual(Array(7).fill("expense_wrong_status"));
    await expect(db().expense.update({ where: { id }, data: { amount: "1.00" } })).rejects.toThrow();
    await expect(db().expense.delete({ where: { id } })).rejects.toThrow();
    expect(await expenseRow(id)).toEqual(before);
  });

  it("filters by status, category and search, and paginates", async () => {
    const org = await seedOrganization();
    const [travel, meals] = [await category(org, "Travel"), await category(org, "Meals")];
    const make = async (overrides: Partial<expenseService.ExpenseInput>, categoryId: string) =>
      (await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId, overrides))).id;
    const taxi = await make({ title: "Taxi to airport", vendor: "City Cabs" }, travel);
    const lunch = await make({ title: "Team lunch", vendor: "Cafe 100%" }, meals);
    await submitExpense(org.contexts.EMPLOYEE, lunch);
    const ids = async (filter: expenseService.ExpenseFilter) => (await listExpenses(org.contexts.OWNER, { scope: "all", ...filter })).items.map((item) => item.id).sort();

    expect(await ids({})).toEqual([taxi, lunch].sort());
    expect(await ids({ status: "SUBMITTED" })).toEqual([lunch]);
    expect(await ids({ categoryId: travel })).toEqual([taxi]);
    expect(await ids({ search: "CABS" })).toEqual([taxi]);
    expect(await ids({ search: "lunch" })).toEqual([lunch]);
    expect(await ids({ search: "100%" })).toEqual([lunch]);
    expect(await ids({ search: "%" })).toEqual([lunch]);
    expect(await ids({ status: "NOPE" as never, categoryId: "'; DROP TABLE expenses;--" })).toEqual([taxi, lunch].sort());

    await db().expense.createMany({
      data: Array.from({ length: 30 }, (_, index) => ({
        organizationId: org.id,
        title: `Bulk ${index}`,
        amount: "1.00",
        currency: "USD",
        categoryId: travel,
        expenseDate: new Date(`${TODAY}T00:00:00.000Z`),
        submittedByMemberId: org.members.employee.memberId,
      })),
    });
    const page = await listExpenses(org.contexts.EMPLOYEE);
    expect(page).toMatchObject({ total: 32, pageCount: 2, pageSize: 25 });
    expect((await listExpenses(org.contexts.EMPLOYEE, { page: 2 })).items).toHaveLength(7);
  });
});

describe("the financial overview", () => {
  it("is for owners, admins and managers", async () => {
    const org = await seedOrganization();
    const period = { from: daysFromNow(-365), to: TODAY };
    for (const role of ["OWNER", "ADMIN", "MANAGER"] as const) await expect(getFinancialOverview(org.contexts[role], period)).resolves.toBeDefined();
    await expectDomainError(getFinancialOverview(org.contexts.EMPLOYEE, period), "forbidden", "insufficient_role");
  });

  it("an organization with nothing yet reports zeros in its own currency, not an empty page", async () => {
    const org = await seedOrganization();
    const overview = await getFinancialOverview(org.contexts.OWNER, { from: daysFromNow(-30), to: TODAY });
    expect(overview.currencies).toHaveLength(1);
    expect(overview.currencies[0]).toMatchObject({ currency: "USD", invoiced: { amount: "0.00" }, invoicedCount: 0, outstanding: { amount: "0.00" }, pendingExpenseCount: 0 });
  });

  it("reports what is in the database, figure by figure", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    // Three issued invoices of 212.40: one unpaid and overdue, one partly paid, one paid. One void, one draft.
    const overdue = await issued(org, { clientId, issueDate: daysFromNow(-40), dueDate: daysFromNow(-10) });
    const partly = await issued(org, { clientId });
    const paid = await issued(org, { clientId });
    const voided = await issued(org, { clientId });
    await voidInvoice(org.contexts.OWNER, voided.id, "Mistake");
    await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
    await recordPayment(org.contexts.OWNER, partly.id, payment("100"));
    await recordPayment(org.contexts.OWNER, paid.id, payment("212.40"));
    const reversed = await recordPayment(org.contexts.OWNER, overdue.id, payment("50"));
    await reversePayment(org.contexts.OWNER, overdue.id, reversed.id, "Bounced");
    // Expenses: one awaiting approval (10), one approved (20), one paid (30), one draft (40), one rejected (50).
    const categoryId = await category(org);
    const expense = async (amount: string) => {
      const { id } = await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId, { amount }));
      return id;
    };
    const [pending, approved, settled, , rejected] = [await expense("10"), await expense("20"), await expense("30"), await expense("40"), await expense("50")];
    for (const id of [pending, approved, settled, rejected]) await submitExpense(org.contexts.EMPLOYEE, id);
    await approveExpense(org.contexts.MANAGER, approved);
    await approveExpense(org.contexts.MANAGER, settled);
    await markExpensePaid(org.contexts.OWNER, settled);
    await rejectExpense(org.contexts.MANAGER, rejected, "No receipt");

    const overview = await getFinancialOverview(org.contexts.MANAGER, { from: daysFromNow(-365), to: TODAY });

    expect(overview.currencies).toEqual([
      {
        currency: "USD",
        // Issued in the period, void and draft excluded: 3 x 212.40
        invoiced: { amount: "637.20", currency: "USD" },
        invoicedCount: 3,
        // Recorded and not reversed: 100 + 212.40
        paymentsRecorded: { amount: "312.40", currency: "USD" },
        paymentCount: 2,
        // Still owed: 212.40 + 112.40
        outstanding: { amount: "324.80", currency: "USD" },
        outstandingCount: 2,
        overdue: { amount: "212.40", currency: "USD" },
        overdueCount: 1,
        // Approved and not yet paid, and paid, never the same expense twice.
        approvedExpenses: { amount: "20.00", currency: "USD" },
        approvedExpenseCount: 1,
        paidExpenses: { amount: "30.00", currency: "USD" },
        paidExpenseCount: 1,
        pendingExpenses: { amount: "10.00", currency: "USD" },
        pendingExpenseCount: 1,
      },
    ]);
  });

  it("the period bounds the period figures only; outstanding and pending are as of now", async () => {
    const org = await seedOrganization();
    const old = await issued(org, { issueDate: daysFromNow(-200), dueDate: daysFromNow(-170) });
    await recordPayment(org.contexts.OWNER, old.id, payment("12.40", { paidOn: daysFromNow(-190) }));
    await issued(org);

    const recent = (await getFinancialOverview(org.contexts.OWNER, { from: daysFromNow(-30), to: TODAY })).currencies[0]!;
    expect(recent).toMatchObject({
      invoiced: { amount: "212.40" },
      invoicedCount: 1,
      paymentsRecorded: { amount: "0.00" },
      // Both invoices are still owed, whatever the period.
      outstanding: { amount: "412.40" },
      outstandingCount: 2,
      overdue: { amount: "200.00" },
    });
    const longAgo = (await getFinancialOverview(org.contexts.OWNER, { from: daysFromNow(-365), to: daysFromNow(-100) })).currencies[0]!;
    expect(longAgo).toMatchObject({ invoiced: { amount: "212.40" }, paymentsRecorded: { amount: "12.40" }, paymentCount: 1 });
  });

  it("never adds currencies together: each is reported on its own", async () => {
    const org = await seedOrganization();
    await issued(org);
    await updateOrganizationSettings(org.contexts.OWNER, { name: "Two Currencies", brandColor: null, currency: "RWF", timezone: "UTC" });
    const clientId = await newClient(org);
    const { id } = await createInvoice(org.contexts.OWNER, invoiceInput(clientId, { items: [{ description: "Service", quantity: "1", unitPrice: "50000" }], discount: null, taxRate: null }));
    await issueInvoice(org.contexts.OWNER, id);

    const overview = await getFinancialOverview(org.contexts.OWNER, { from: daysFromNow(-30), to: TODAY });
    expect(overview.currencies.map((entry) => [entry.currency, entry.invoiced.amount, entry.outstanding.amount])).toEqual([
      ["RWF", "50000", "50000"],
      ["USD", "212.40", "212.40"],
    ]);
  });

  it("resolves a period from untrusted input", () => {
    const { resolvePeriod, defaultPeriod } = overviewService;
    expect(defaultPeriod("2026-12-01")).toEqual({ from: "2026-01-01", to: "2026-12-01" });
    expect(resolvePeriod("2026-03-01", "2026-03-31", "2026-12-01")).toEqual({ from: "2026-03-01", to: "2026-03-31" });
    expect(resolvePeriod("2026-03-31", "2026-03-01", "2026-12-01")).toEqual({ from: "2026-03-01", to: "2026-03-31" });
    for (const bad of ["2026-02-30", "yesterday", "", undefined, 20260101, "'; DROP TABLE invoices;--"]) {
      expect(resolvePeriod(bad, bad, "2026-12-01")).toEqual({ from: "2026-01-01", to: "2026-12-01" });
    }
  });
});

describe("another organization's financial records", () => {
  type Ids = { client: string; invoice: string; payment: string; expense: string; category: string; member: string };
  const operations: Record<string, (context: TenantContext, ids: Ids) => Promise<unknown>> = {
    // clients.ts
    createClient: (context) => createClient(context, clientInput()),
    updateClient: (context, ids) => updateClient(context, ids.client, clientInput({ name: "Hijacked" })),
    setClientArchived: (context, ids) => setClientArchived(context, ids.client, true),
    listClients: (context) => listClients(context),
    getClient: (context, ids) => getClient(context, ids.client),
    listClientOptions: (context) => listClientOptions(context),
    clientVisible: (context, ids) => clientService.clientVisible(context, ids.client).then((visible) => (visible ? Promise.reject(new Error("visible")) : "no")),
    // invoices.ts
    createInvoice: (context, ids) => createInvoice(context, invoiceInput(ids.client)),
    updateInvoice: (context, ids) => updateInvoice(context, ids.invoice, invoiceInput(ids.client)),
    deleteInvoice: (context, ids) => deleteInvoice(context, ids.invoice),
    issueInvoice: (context, ids) => issueInvoice(context, ids.invoice),
    voidInvoice: (context, ids) => voidInvoice(context, ids.invoice, "Hijacked"),
    recordPayment: (context, ids) => recordPayment(context, ids.invoice, payment("1")),
    reversePayment: (context, ids) => reversePayment(context, ids.invoice, ids.payment, "Hijacked"),
    listInvoices: (context) => listInvoices(context),
    getInvoice: (context, ids) => getInvoice(context, ids.invoice),
    invoiceVisible: (context, ids) => invoiceService.invoiceVisible(context, ids.invoice).then((visible) => (visible ? Promise.reject(new Error("visible")) : "no")),
    // expenses.ts
    createCategory: (context) => createCategory(context, `Category ${randomUUID().slice(0, 8)}`),
    renameCategory: (context, ids) => renameCategory(context, ids.category, "Hijacked"),
    setCategoryArchived: (context, ids) => setCategoryArchived(context, ids.category, true),
    listCategories: (context) => listCategories(context, { includeArchived: true }),
    createExpense: (context, ids) => createExpense(context, expenseInput(ids.category)),
    updateExpense: (context, ids) => updateExpense(context, ids.expense, expenseInput(ids.category)),
    deleteExpense: (context, ids) => deleteExpense(context, ids.expense),
    submitExpense: (context, ids) => submitExpense(context, ids.expense),
    reopenExpense: (context, ids) => reopenExpense(context, ids.expense),
    approveExpense: (context, ids) => approveExpense(context, ids.expense),
    rejectExpense: (context, ids) => rejectExpense(context, ids.expense, "Hijacked"),
    markExpensePaid: (context, ids) => markExpensePaid(context, ids.expense),
    listExpenses: (context) => listExpenses(context, { scope: "all" }),
    getExpense: (context, ids) => getExpense(context, ids.expense),
    expenseVisible: (context, ids) => expenseService.expenseVisible(context, ids.expense).then((visible) => (visible ? Promise.reject(new Error("visible")) : "no")),
    // overview.ts
    getFinancialOverview: (context) => getFinancialOverview(context, { from: daysFromNow(-365), to: TODAY }),
  };
  const pure = new Set(["defaultPeriod", "resolvePeriod"]);

  it("every exported finance operation is exercised here", () => {
    const exported = [clientService, invoiceService, expenseService, overviewService]
      .flatMap((service) => Object.entries(service))
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(exported.filter((name) => !(name in operations) && !pure.has(name)), "add these to `operations`").toEqual([]);
    expect(exported.length).toBe(Object.keys(operations).length + pure.size);
  });

  async function victimWithRecords() {
    const victim = await seedOrganization();
    const invoice = await issued(victim, { clientId: await newClient(victim, { name: "Victim Secret Client" }) });
    const paid = await recordPayment(victim.contexts.OWNER, invoice.id, payment("12.40"));
    const categoryId = await category(victim, "Victim Secret Category");
    const { id: expense } = await createExpense(victim.contexts.EMPLOYEE, expenseInput(categoryId, { title: "Victim Secret Expense" }));
    await submitExpense(victim.contexts.EMPLOYEE, expense);
    const ids: Ids = { client: invoice.clientId, invoice: invoice.id, payment: paid.id, expense, category: categoryId, member: victim.members.owner.memberId };
    return { victim, ids, number: invoice.number };
  }

  it.each(ROLES)("attacker %s: nothing of the victim's can be read or changed by naming its ids", async (role) => {
    const [{ victim, ids, number }, attacker] = await Promise.all([victimWithRecords(), seedOrganization()]);
    const context = attacker.contexts[role];
    const before = await financeState(victim.id);
    const attackerBefore = await financeState(attacker.id);
    const refusals = ["client_not_found", "invoice_not_found", "payment_not_found", "expense_not_found", "expense_category_not_found", "insufficient_role"];

    const names = Object.keys(operations);
    const settled = await Promise.allSettled(names.map((name) => operations[name]!(context, ids)));

    for (const [index, result] of settled.entries()) {
      const name = names[index]!;
      if (result.status === "rejected") {
        expect(result.reason, `${role} ${name}`).toBeInstanceOf(DomainError);
        expect(refusals, `${role} ${name}: ${(result.reason as DomainError).reason}`).toContain((result.reason as DomainError).reason);
      } else {
        const serialised = JSON.stringify(result.value ?? null);
        for (const secret of ["Victim Secret", number, ids.invoice, ids.expense, ids.client]) expect(serialised, `${role} ${name}`).not.toContain(secret);
      }
    }
    // Everything that names one of the victim's records is refused.
    for (const name of names.filter((candidate) => /^(update|delete|issue|void|record|reverse|get|rename|set|submit|reopen|approve|reject|mark)/.test(candidate) && candidate !== "getFinancialOverview")) {
      expect(settled[names.indexOf(name)]!.status, `${role} ${name}`).toBe("rejected");
    }
    for (const name of ["createInvoice", "createExpense"]) expect(settled[names.indexOf(name)]!.status, `${role} ${name}`).toBe("rejected");

    expect(await financeState(victim.id)).toEqual(before);
    // The attacker's own organization gained only what the attacker was allowed to create there.
    const after = await financeState(attacker.id);
    expect([after.invoices, after.payments, after.expenses, after.nextNumber]).toEqual([attackerBefore.invoices, attackerBefore.payments, attackerBefore.expenses, attackerBefore.nextNumber]);
  });

  it("an attacker's own records cannot be combined with the victim's", async () => {
    const [{ victim, ids }, attacker] = await Promise.all([victimWithRecords(), seedOrganization()]);
    const owner = attacker.contexts.OWNER;
    const own = await issued(attacker);
    const ownPayment = await recordPayment(owner, own.id, payment("10"));
    const ownCategory = await category(attacker);
    const { id: ownExpense } = await createExpense(owner, expenseInput(ownCategory));
    const before = await financeState(victim.id);

    const results = await outcomes([
      // The victim's client on the attacker's invoice; the victim's payment through the attacker's invoice; and the reverse.
      createInvoice(owner, invoiceInput(ids.client)),
      reversePayment(owner, own.id, ids.payment, "Mine now"),
      reversePayment(owner, ids.invoice, ownPayment.id, "Mine now"),
      // The victim's category on the attacker's expense.
      updateExpense(owner, ownExpense, expenseInput(ids.category)),
      createExpense(owner, expenseInput(ids.category)),
    ]);

    expect(results).toEqual(["client_not_found", "payment_not_found", "invoice_not_found", "expense_category_not_found", "expense_category_not_found"]);
    expect(await financeState(victim.id)).toEqual(before);
    expect(victim.id).not.toBe(attacker.id);
    const overview = await getFinancialOverview(owner, { from: daysFromNow(-365), to: TODAY });
    // Only the attacker's own 212.40 invoice: none of the victim's figures.
    expect(overview.currencies.map((entry) => entry.invoiced.amount)).toEqual(["212.40"]);
  });

  it("someone in two organizations keeps their records apart", async () => {
    const [a, b] = await Promise.all([seedOrganization(), seedOrganization()]);
    await addMember(b.id, "ADMIN", "ACTIVE", a.members.owner);
    const inB = await contextFor(a.members.owner, b.slug);
    const inA = await issued(a);

    await expectDomainError(getInvoice(inB, inA.id), "not_found", "invoice_not_found");
    await expectDomainError(recordPayment(inB, inA.id, payment("1")), "not_found", "invoice_not_found");
    await expectDomainError(createInvoice(inB, invoiceInput(inA.clientId)), "not_found", "client_not_found");
    expect((await listInvoices(inB)).items).toEqual([]);
    expect((await getFinancialOverview(inB, { from: daysFromNow(-365), to: TODAY })).currencies[0]).toMatchObject({ invoicedCount: 0 });
    // Numbering is per organization: B's first invoice is number one, whatever A has issued.
    expect((await issued(b)).number.slice(-6)).toBe("000001");
  });
});

describe("authorization follows the database, not the context", () => {
  it("a demoted admin loses the right to manage and pay at once; a suspended or removed member can do nothing", async () => {
    const org = await seedOrganization();
    const { id } = await issued(org);
    const staleAdmin = org.contexts.ADMIN;
    const staleManager = org.contexts.MANAGER;
    const staleEmployee = org.contexts.EMPLOYEE;
    const categoryId = await category(org);
    const { id: expense } = await createExpense(staleEmployee, expenseInput(categoryId));
    await submitExpense(staleEmployee, expense);
    const { id: adminsDraft } = await createExpense(staleAdmin, expenseInput(categoryId));

    await changeMemberRole(org.contexts.OWNER, org.members.admin.memberId, "EMPLOYEE");
    expect(await outcomes([recordPayment(staleAdmin, id, payment("1")), voidInvoice(staleAdmin, id, "x"), createClient(staleAdmin, clientInput()), approveExpense(staleAdmin, expense), createCategory(staleAdmin, "X")])).toEqual([
      "insufficient_role",
      "insufficient_role",
      "insufficient_role",
      // As an employee they can no longer even see somebody else's expense.
      "expense_not_found",
      "insufficient_role",
    ]);
    // Their own draft is still theirs.
    await expect(submitExpense(staleAdmin, adminsDraft)).resolves.toBeUndefined();

    await suspendMember(org.contexts.OWNER, org.members.manager.memberId);
    await removeMember(org.contexts.OWNER, org.members.employee.memberId);
    await expectDomainError(approveExpense(staleManager, expense), "not_found", "organization_not_found");
    await expectDomainError(createExpense(staleEmployee, expenseInput(categoryId)), "not_found", "organization_not_found");
    await expect(contextFor(org.members.manager, org.slug)).rejects.toThrow(/No active membership/);
    // What they filed is still there, and can still be reviewed and paid by others.
    await approveExpense(org.contexts.OWNER, expense);
    expect(await expenseRow(expense)).toMatchObject({ status: "APPROVED", submittedByMemberId: org.members.employee.memberId });
  });

  it("a forged context is refused by every operation", async () => {
    const org = await seedOrganization();
    const forged = { ...org.contexts.EMPLOYEE, role: "OWNER" } as TenantContext;
    for (const attempt of [listClients(forged), listInvoices(forged), listExpenses(forged, { scope: "all" }), createClient(forged, clientInput()), getFinancialOverview(forged, { from: TODAY, to: TODAY })]) {
      await expect(attempt).rejects.toThrow(TypeError);
    }
  });

  it("a department manager or project lead gains nothing in finance", async () => {
    const org = await seedOrganization();
    await db().department.create({ data: { organizationId: org.id, name: "Finance", managerMemberId: org.members.employee.memberId } });
    const context = await contextFor(org.members.employee, org.slug);
    expect(await outcomes([listClients(context), listInvoices(context), getFinancialOverview(context, { from: TODAY, to: TODAY }), createCategory(context, "Mine")])).toEqual(
      Array(4).fill("insufficient_role"),
    );
  });
});

describe("concurrency", () => {
  it("invoices issued at the same moment get distinct, consecutive numbers", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const drafts = await Promise.all(Array.from({ length: 12 }, () => createInvoice(org.contexts.OWNER, invoiceInput(clientId))));

    const results = await Promise.all(drafts.map((draft, index) => issueInvoice(org.contexts[index % 2 === 0 ? "OWNER" : "ADMIN"], draft.id)));

    const sequences = results.map((result) => Number(result.number.slice(-6))).sort((x, y) => x - y);
    expect(sequences).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
    expect(new Set(results.map((result) => result.number)).size).toBe(12);
    expect((await financeState(org.id)).nextNumber).toBe(13);
  });

  it("issuing the same draft many times at once issues it once and uses one number", async () => {
    const org = await seedOrganization();
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(await newClient(org)));

    const results = await outcomes(Array.from({ length: 6 }, () => issueInvoice(org.contexts.OWNER, draft.id)));

    expect(results.filter((result) => result === "ok")).toHaveLength(1);
    expect(results.filter((result) => result !== "ok")).toEqual(Array(5).fill("invoice_not_draft"));
    expect((await financeState(org.id)).nextNumber).toBe(2);
  });

  it("payments recorded at the same moment never exceed the balance", async () => {
    for (let round = 0; round < 4; round++) {
      const org = await seedOrganization();
      const { id } = await issued(org);

      // Eight payments of 60 against 212.40: three fit.
      const results = await outcomes(Array.from({ length: 8 }, (_, index) => recordPayment(org.contexts[index % 2 === 0 ? "OWNER" : "ADMIN"], id, payment("60"))));

      expect(results.filter((result) => result === "ok"), `round ${round}: ${results}`).toHaveLength(3);
      expect(results.filter((result) => result !== "ok")).toEqual(Array(5).fill("payment_exceeds_balance"));
      const row = await invoiceRow(id);
      expect([String(row.amountPaid), row.status, row.payments.length]).toEqual(["180", "PARTIALLY_PAID", 3]);
    }
  }, 60_000);

  it("the last of the balance goes to exactly one of two simultaneous payments", async () => {
    const org = await seedOrganization();
    const { id } = await issued(org);
    await recordPayment(org.contexts.OWNER, id, payment("200"));

    const results = await outcomes([recordPayment(org.contexts.OWNER, id, payment("12.40")), recordPayment(org.contexts.ADMIN, id, payment("12.40"))]);

    expect(results.sort()).toEqual(["invoice_not_payable", "ok"]);
    expect(await invoiceRow(id)).toMatchObject({ status: "PAID" });
  });

  it("voiding while a payment is being recorded: one of them happens, never both", async () => {
    for (let round = 0; round < 6; round++) {
      const org = await seedOrganization();
      const { id } = await issued(org);

      const [paid, voided] = await outcomes([recordPayment(org.contexts.OWNER, id, payment("50")), voidInvoice(org.contexts.ADMIN, id, "Issued in error")]);

      const row = await invoiceRow(id);
      expect([`${paid}/${voided}`], `round ${round}`).toEqual([row.status === "VOID" ? "invoice_not_payable/ok" : "ok/invoice_has_payments"]);
      expect(row.status === "VOID" ? row.payments.length : row.payments.length).toBe(row.status === "VOID" ? 0 : 1);
    }
  }, 60_000);

  it("two reviewers acting at once: the expense is reviewed once and nothing is overwritten", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const categoryId = await category(org);
      const { id } = await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId));
      await submitExpense(org.contexts.EMPLOYEE, id);

      const results = await outcomes([
        approveExpense(org.contexts.OWNER, id),
        rejectExpense(org.contexts.ADMIN, id, "Not allowed"),
        approveExpense(org.contexts.MANAGER, id),
      ]);

      expect(results.filter((result) => result === "ok"), `round ${round}: ${results}`).toHaveLength(1);
      expect(results.filter((result) => result !== "ok")).toEqual(["expense_wrong_status", "expense_wrong_status"]);
      const row = await expenseRow(id);
      const winner = [org.members.owner.memberId, org.members.admin.memberId, org.members.manager.memberId][results.indexOf("ok")];
      expect(row.reviewerMemberId).toBe(winner);
      expect(row.status).toBe(results.indexOf("ok") === 1 ? "REJECTED" : "APPROVED");
      expect((await activityFor(org.id)).filter((entry) => entry.entityId === id && /approved|rejected/.test(entry.action))).toHaveLength(1);
    }
  }, 60_000);

  it("approving while its owner edits or withdraws: the edit lands before, or is refused after", async () => {
    for (let round = 0; round < 5; round++) {
      const org = await seedOrganization();
      const categoryId = await category(org);
      const { id } = await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId, { amount: "10" }));

      // The owner edits the amount and submits; a manager approves as soon as it is there.
      const [edit, submit, approve] = await outcomes([
        updateExpense(org.contexts.EMPLOYEE, id, expenseInput(categoryId, { amount: "900" })),
        submitExpense(org.contexts.EMPLOYEE, id),
        approveExpense(org.contexts.MANAGER, id),
      ]);

      const row = await expenseRow(id);
      expect(submit, `round ${round}`).toBe("ok");
      // What was approved is what is stored: an edit never slips in afterwards.
      if (approve === "ok") {
        expect(row.status).toBe("APPROVED");
        const approvedAmount = ((await activityFor(org.id)).find((entry) => entry.action === "expense.approved")?.metadata as { amount: string }).amount;
        expect(`${String(row.amount)}`).toBe(String(Number(approvedAmount)));
      } else {
        expect(approve).toBe("expense_wrong_status");
        expect(row.status).toBe("SUBMITTED");
      }
      expect(["ok", "expense_wrong_status"]).toContain(edit);
    }
  }, 60_000);

  it("archiving a client or a category while they are being used: used first, or refused", async () => {
    for (let round = 0; round < 4; round++) {
      const org = await seedOrganization();
      const clientId = await newClient(org);
      const categoryId = await category(org);
      const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));

      const [issue, archiveClient, file, archiveCategory] = await outcomes([
        issueInvoice(org.contexts.OWNER, draft.id),
        setClientArchived(org.contexts.ADMIN, clientId, true),
        createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId)),
        setCategoryArchived(org.contexts.ADMIN, categoryId, true),
      ]);

      expect([archiveClient, archiveCategory], `round ${round}`).toEqual(["ok", "ok"]);
      expect(["ok", "client_archived"]).toContain(issue);
      expect(["ok", "expense_category_archived"]).toContain(file);
      expect((await invoiceRow(draft.id)).status).toBe(issue === "ok" ? "ISSUED" : "DRAFT");
      expect(await db().expense.count({ where: { organizationId: org.id } })).toBe(file === "ok" ? 1 : 0);
    }
  }, 60_000);
});

describe("failures", () => {
  it("if the audit entry cannot be written, the financial change is rolled back with it", async () => {
    const org = await seedOrganization();
    const clientId = await newClient(org);
    const draft = await createInvoice(org.contexts.OWNER, invoiceInput(clientId));
    const live = await issued(org, { clientId });
    const paid = await recordPayment(org.contexts.OWNER, live.id, payment("10"));
    const categoryId = await category(org);
    const { id: expense } = await createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId));
    await submitExpense(org.contexts.EMPLOYEE, expense);
    const before = await financeState(org.id);
    const fail = () => vi.mocked(activity.recordActivity).mockRejectedValueOnce(new Error("injected failure"));
    const attempts: (() => Promise<unknown>)[] = [
      () => createClient(org.contexts.OWNER, clientInput()),
      () => createInvoice(org.contexts.OWNER, invoiceInput(clientId)),
      () => updateInvoice(org.contexts.OWNER, draft.id, invoiceInput(clientId, { notes: "Never saved" })),
      () => issueInvoice(org.contexts.OWNER, draft.id),
      () => deleteInvoice(org.contexts.OWNER, draft.id),
      () => recordPayment(org.contexts.OWNER, live.id, payment("50")),
      () => reversePayment(org.contexts.OWNER, live.id, paid.id, "Never reversed"),
      () => approveExpense(org.contexts.MANAGER, expense),
      () => rejectExpense(org.contexts.MANAGER, expense, "Never rejected"),
      () => createExpense(org.contexts.EMPLOYEE, expenseInput(categoryId)),
      () => createCategory(org.contexts.OWNER, "Never Created"),
    ];

    for (const attempt of attempts) {
      fail();
      await expect(attempt()).rejects.toThrow("injected failure");
    }
    // Nothing moved: no record, no balance, and no invoice number was consumed.
    expect(await financeState(org.id)).toEqual(before);
  });

  it("every refusal is a DomainError with a reason from the closed list, and no database detail", async () => {
    const org = await seedOrganization();
    const { id } = await issued(org);
    const failures = await Promise.allSettled([
      getInvoice(org.contexts.EMPLOYEE, id),
      getInvoice(org.contexts.OWNER, "../../etc/passwd"),
      recordPayment(org.contexts.OWNER, id, payment("1' OR '1'='1")),
      recordPayment(org.contexts.OWNER, id, payment("500")),
      createInvoice(org.contexts.OWNER, invoiceInput("x' OR '1'='1")),
      getExpense(org.contexts.OWNER, "00000000-0000-0000-0000-00000000000"),
      createExpense(org.contexts.OWNER, expenseInput("x' OR '1'='1")),
      updateClient(org.contexts.OWNER, randomUUID(), clientInput()),
      voidInvoice(org.contexts.OWNER, id, "\u0000"),
    ]);
    for (const [index, failure] of failures.entries()) {
      expect(failure.status, `case ${index}`).toBe("rejected");
      const error = (failure as PromiseRejectedResult).reason as DomainError;
      expect(error, `case ${index}`).toBeInstanceOf(DomainError);
      expect(domainErrorReasons).toContain(error.reason);
      expect(error.message).toMatch(/^(not_found|forbidden|conflict|invalid): [a-z_]+$/);
    }
  });

  it("after everything in this file, every invoice agrees with its lines and payments and no reviewer reviewed their own expense", async () => {
    const invoices = await db().$queryRaw<{ id: string }[]>`
      SELECT i.id FROM invoices i
       WHERE i.subtotal <> (SELECT COALESCE(sum(t.line_total), 0) FROM invoice_items t WHERE t.invoice_id = i.id)
          OR i.amount_paid <> (SELECT COALESCE(sum(p.amount), 0) FROM payments p WHERE p.invoice_id = i.id AND p.reversed_at IS NULL)
          OR i.amount_paid > i.total OR i.total <> i.subtotal - i.discount + i.tax_amount`;
    const numbers = await db().$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM (SELECT organization_id, number FROM invoices WHERE number IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1) duplicates`;
    const selfReviewed = await db().expense.count({ where: { reviewerMemberId: { not: null }, AND: { reviewer: { is: {} } }, submittedByMemberId: { equals: db().expense.fields.reviewerMemberId } } });
    expect([invoices, Number(numbers[0]!.n), selfReviewed]).toEqual([[], 0, 0]);
  });
});
