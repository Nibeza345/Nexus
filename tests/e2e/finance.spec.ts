import type { Page } from "@playwright/test";

import { activity, addMember, client, expense, invoice, payments, seedDraftInvoices, sql } from "./support/database";
import { expect, registerAndVerify, test } from "./support/fixtures";
import { captureAction, createOrganization, newUser, NOT_FOUND, replayAction, type Visitor } from "./support/organizations";

/**
 * Financial management in the browser, against the production build: billing
 * a client from draft to paid, the expense approval chain, what each role is
 * offered, and what none of them can do by forging requests.
 *
 * Amounts are asserted twice wherever it matters: as the page shows them, and
 * as the database holds them.
 */

const MISSING = "018f2b6c-7a10-7000-8000-00000000dead";
const LEAK = /prisma|P20\d\d|SELECT |organization_members|NX0\d\d/;

const closeAll = async (...visitors: Visitor[]) => {
  for (const visitor of visitors) await visitor.context.close();
};
const lastSegment = (page: Page) => new URL(page.url()).pathname.split("/").pop()!;

async function createClient(page: Page, slug: string, name: string, billingAddress?: string) {
  await page.goto(`/${slug}/finance/clients`);
  const form = page.getByTestId("client-form").filter({ visible: true });
  await form.getByLabel("Client name").fill(name);
  if (billingAddress) await form.getByLabel("Billing address").fill(billingAddress);
  await form.getByRole("button", { name: "Create client" }).click();
  await expect(page).toHaveURL(/\/finance\/clients\/[0-9a-f-]{36}\?notice=client-created$/);
  return lastSegment(page);
}

interface Line {
  description: string;
  quantity: string;
  unitPrice: string;
}

async function fillLines(page: Page, lines: Line[]) {
  const form = page.getByTestId("invoice-form").filter({ visible: true });
  for (const [index, line] of lines.entries()) {
    if (index > 0) await form.getByTestId("add-invoice-line").filter({ visible: true }).click();
    const row = form.getByTestId("invoice-line").filter({ visible: true }).nth(index);
    await row.getByLabel(/^Description/).fill(line.description);
    await row.getByLabel("Quantity").fill(line.quantity);
    await row.getByLabel(/^Unit price/).fill(line.unitPrice);
  }
}

async function createDraft(
  page: Page,
  slug: string,
  clientName: string,
  lines: Line[],
  options: { discount?: string; taxRate?: string; beforeSubmit?: () => Promise<void> } = {},
) {
  await page.goto(`/${slug}/finance/invoices/new`);
  const form = page.getByTestId("invoice-form").filter({ visible: true });
  await form.getByLabel("Client", { exact: true }).selectOption({ label: clientName });
  await form.getByLabel("Due date").fill("2099-12-31");
  await fillLines(page, lines);
  if (options.discount) await form.getByLabel(/^Discount/).fill(options.discount);
  if (options.taxRate) await form.getByLabel(/^Tax rate/).fill(options.taxRate);
  await options.beforeSubmit?.();
  await form.getByRole("button", { name: "Create draft invoice" }).click();
  await expect(page).toHaveURL(/\/finance\/invoices\/[0-9a-f-]{36}\?notice=invoice-created$/);
  return lastSegment(page);
}

async function issue(page: Page) {
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await page.getByRole("button", { name: "Confirm: issue this invoice" }).click();
  await expect(page).toHaveURL(/notice=invoice-issued$/);
}

async function recordPayment(page: Page, amount: string) {
  const form = page.getByTestId("payment-form").filter({ visible: true });
  await form.getByLabel(/^Amount/).fill(amount);
  await form.getByLabel("Method").selectOption("MOBILE_MONEY");
  await form.getByRole("button", { name: "Record payment" }).click();
}

async function createCategory(page: Page, slug: string, name: string) {
  await page.goto(`/${slug}/finance/expenses/categories`);
  const form = page.getByTestId("category-form").filter({ visible: true });
  await form.getByLabel("Category name").fill(name);
  await form.getByRole("button", { name: "Create category" }).click();
  await expect(page).toHaveURL(/notice=category-created$/);
}

async function createExpense(page: Page, slug: string, title: string, amount: string, category: string) {
  await page.goto(`/${slug}/finance/expenses/new`);
  const form = page.getByTestId("expense-form").filter({ visible: true });
  await form.getByLabel("What was it for?").fill(title);
  await form.getByLabel(/^Amount/).fill(amount);
  await form.getByLabel("Category").selectOption({ label: category });
  await form.getByRole("button", { name: "Save as draft" }).click();
  await expect(page).toHaveURL(/\/finance\/expenses\/[0-9a-f-]{36}\?notice=expense-created$/);
  return lastSegment(page);
}

async function submitExpense(page: Page) {
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await page.getByRole("button", { name: "Confirm: submit" }).click();
  await expect(page).toHaveURL(/notice=expense-submitted$/);
}

const metric = (page: Page, name: string) => page.getByTestId(`metric-${name}-amount`).filter({ visible: true });
const status = async (visitor: { page: Page }, path: string) => (await visitor.page.request.get(path, { maxRedirects: 0 })).status();

test.describe("billing a client", () => {
  test("an owner drafts an invoice, the server calculates it, and it is issued, paid in two parts and printed", async ({ page }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Harbour Studio");
    const base = `/${slug}/finance`;

    // 1. A client.
    await page.goto(`${base}/clients`);
    await expect(page.getByTestId("no-clients").filter({ visible: true })).toBeVisible();
    const clientId = await createClient(page, slug, "Northwind Traders", "12 Harbour Road\nKigali");
    await expect(page.getByText("Client created.").first()).toBeVisible();
    await expect(page.getByTestId("client-details").filter({ visible: true })).toContainText("12 Harbour Road");

    // 2–4. A draft with three lines, a discount and a tax rate. The request also
    // carries totals, a status, a currency and a number that no form field
    // offers: an attempt to dictate the figures. None of it is read.
    const invoiceId = await createDraft(
      page,
      slug,
      "Northwind Traders",
      [
        { description: "Design work", quantity: "2.5", unitPrice: "100.10" },
        { description: "Hosting", quantity: "3", unitPrice: "19.99" },
        { description: "Sundries", quantity: "0.333", unitPrice: "0.10" },
      ],
      {
        discount: "10.25",
        taxRate: "18",
        beforeSubmit: () =>
          page.getByTestId("invoice-form").filter({ visible: true }).evaluate((form) => {
            const forged = { total: "1.00", subtotal: "1.00", taxAmount: "0", amountPaid: "354.00", status: "PAID", currency: "EUR", number: "INV-1999-000001", itemLineTotal: "0.01", lineTotal: "0.01" };
            for (const [name, value] of Object.entries(forged)) {
              const input = document.createElement("input");
              input.type = "hidden";
              input.name = name;
              input.value = value;
              form.appendChild(input);
            }
          }),
      },
    );
    // 250.25 + 59.97 + 0.03 (0.0333 rounded half up) = 310.25; less 10.25 = 300.00; 18% = 54.00.
    await expect(page.getByTestId("line-total").filter({ visible: true })).toHaveText(["USD 250.25", "USD 59.97", "USD 0.03"]);
    await expect(page.getByTestId("document-subtotal").filter({ visible: true })).toHaveText("USD 310.25");
    await expect(page.getByTestId("document-discount").filter({ visible: true })).toContainText("USD 10.25");
    await expect(page.getByTestId("document-tax").filter({ visible: true })).toHaveText("USD 54.00");
    await expect(page.getByTestId("document-total").filter({ visible: true })).toHaveText("USD 354.00");
    await expect(page.getByTestId("invoice-status").filter({ visible: true })).toHaveText("Draft");
    await expect(page.getByTestId("document-number").filter({ visible: true })).toHaveText("DRAFT");
    expect(await invoice(invoiceId)).toMatchObject({
      number: null,
      status: "DRAFT",
      currency: "USD",
      subtotal: "310.25",
      discount: "10.25",
      tax_amount: "54.00",
      total: "354.00",
      amount_paid: "0.00",
      lines: 3,
    });

    // Editing the draft recalculates everything. 310.32 - 10.25 = 300.07; 18% = 54.0126, so 54.01.
    await page.getByTestId("edit-invoice-link").filter({ visible: true }).click();
    await expect(page).toHaveURL(new RegExp(`/invoices/${invoiceId}/edit$`));
    await expect(page.getByTestId("invoice-line").filter({ visible: true })).toHaveCount(3);
    await page.getByTestId("invoice-line").filter({ visible: true }).nth(2).getByLabel("Quantity").fill("1");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(/notice=invoice-saved$/);
    await expect(page.getByTestId("document-total").filter({ visible: true })).toHaveText("USD 354.08");
    expect(await invoice(invoiceId)).toMatchObject({ subtotal: "310.32", tax_amount: "54.01", total: "354.08" });

    // A draft cannot take a payment: the form is not offered.
    await expect(page.getByTestId("payment-form").filter({ visible: true })).toHaveCount(0);

    // 5. Issue: a number, a fixed invoice, a snapshot of the client.
    await issue(page);
    await expect(page.getByText("Invoice issued. It can no longer be edited.").first()).toBeVisible();
    const issued = await invoice(invoiceId);
    expect(issued).toMatchObject({ status: "ISSUED", total: "354.08", client_name: "Northwind Traders", client_address: "12 Harbour Road\nKigali" });
    expect(issued!.number).toMatch(/^INV-\d{4}-000001$/);
    await expect(page.getByTestId("invoice-title").filter({ visible: true })).toHaveText(issued!.number!);
    await expect(page.getByTestId("invoice-status").filter({ visible: true })).toHaveText("Issued");
    await expect(page.getByTestId("edit-invoice-link").filter({ visible: true })).toHaveCount(0);
    await page.goto(`${base}/invoices/${invoiceId}/edit`);
    await expect(page.getByTestId("permission-denied").filter({ visible: true })).toContainText("Only drafts can be edited");
    await expect(page.getByTestId("invoice-form").filter({ visible: true })).toHaveCount(0);

    // Changing the client afterwards does not rewrite the issued invoice.
    await page.goto(`${base}/clients/${clientId}`);
    await page.getByTestId("client-form").filter({ visible: true }).getByLabel("Billing address").fill("99 New Street");
    await page.getByRole("button", { name: "Save client" }).click();
    await expect(page).toHaveURL(/notice=client-saved$/);
    await page.goto(`${base}/invoices/${invoiceId}`);
    await expect(page.getByTestId("document-client").filter({ visible: true })).toContainText("12 Harbour Road");
    await expect(page.getByTestId("document-client").filter({ visible: true })).not.toContainText("99 New Street");

    // 6–7. A partial payment.
    await recordPayment(page, "100");
    await expect(page).toHaveURL(/notice=payment-recorded$/);
    await expect(page.getByTestId("invoice-status").filter({ visible: true })).toHaveText("Partially paid");
    await expect(page.getByTestId("balance-paid").filter({ visible: true })).toHaveText("USD 100.00");
    await expect(page.getByTestId("balance-outstanding").filter({ visible: true })).toHaveText("USD 254.08");
    expect(await invoice(invoiceId)).toMatchObject({ status: "PARTIALLY_PAID", amount_paid: "100.00" });
    await page.goto(base);
    await expect(metric(page, "invoiced")).toHaveText("USD 354.08");
    await expect(metric(page, "payments")).toHaveText("USD 100.00");
    await expect(metric(page, "outstanding")).toHaveText("USD 254.08");
    await expect(metric(page, "overdue")).toHaveText("USD 0.00");

    // More than is owed is refused, by one cent.
    await page.goto(`${base}/invoices/${invoiceId}`);
    await recordPayment(page, "254.09");
    await expect(page.getByTestId("payment-form").filter({ visible: true }).getByTestId("form-message").filter({ visible: true })).toBeVisible();
    expect(await invoice(invoiceId)).toMatchObject({ status: "PARTIALLY_PAID", amount_paid: "100.00" });
    expect(await payments(invoiceId)).toHaveLength(1);

    // 8–9. The rest.
    await recordPayment(page, "254.08");
    await expect(page).toHaveURL(/notice=payment-recorded$/);
    await expect(page.getByTestId("invoice-status").filter({ visible: true })).toHaveText("Paid");
    await expect(page.getByTestId("balance-outstanding").filter({ visible: true })).toHaveText("USD 0.00");
    await expect(page.getByTestId("payment-form").filter({ visible: true })).toHaveCount(0);
    await expect(page.getByTestId("payment-row").filter({ visible: true })).toHaveCount(2);
    await expect(page.getByTestId("void-blocked").filter({ visible: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Void invoice" })).toHaveCount(0);
    expect(await invoice(invoiceId)).toMatchObject({ status: "PAID", amount_paid: "354.08", total: "354.08" });
    expect((await payments(invoiceId)).map((row) => [row.amount, row.currency, row.method, row.reversed])).toEqual([
      ["100.00", "USD", "MOBILE_MONEY", false],
      ["254.08", "USD", "MOBILE_MONEY", false],
    ]);

    // 10. The print view: the document, and nothing of the application around it.
    await page.getByTestId("print-view-link").filter({ visible: true }).click();
    await expect(page).toHaveURL(new RegExp(`/invoices/${invoiceId}/print$`));
    await page.emulateMedia({ media: "print" });
    const printed = page.getByTestId("invoice-document").filter({ visible: true });
    await expect(printed).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Organization" })).toBeHidden();
    await expect(page.getByTestId("finance-nav").filter({ visible: true })).toBeHidden();
    await expect(page.getByTestId("print-invoice").filter({ visible: true })).toBeHidden();
    await expect(page.getByTestId("document-organization").filter({ visible: true })).toHaveText("Harbour Studio");
    await expect(page.getByTestId("document-number").filter({ visible: true })).toHaveText(issued!.number!);
    await expect(page.getByTestId("document-currency").filter({ visible: true })).toHaveText("USD");
    await expect(page.getByTestId("document-client").filter({ visible: true })).toContainText("Northwind Traders");
    await expect(page.getByTestId("document-line").filter({ visible: true })).toHaveCount(3);
    await expect(page.getByTestId("document-total").filter({ visible: true })).toHaveText("USD 354.08");
    await expect(page.getByTestId("document-paid").filter({ visible: true })).toHaveText("USD 354.08");
    await expect(page.getByTestId("document-outstanding").filter({ visible: true })).toHaveText("USD 0.00");
    await expect(page.getByTestId("document-payments").filter({ visible: true }).getByRole("listitem")).toHaveCount(2);
    // Nothing invented: no bank details, no payment instructions.
    await expect(printed).not.toContainText(/IBAN|SWIFT|bank account|pay to|account number/i);
    await page.emulateMedia({ media: null });
    await expect(page.getByTestId("print-invoice").filter({ visible: true })).toBeVisible();

    // The audit trail has the events, with amounts but without free text.
    const issuedEntries = await activity(slug, "invoice.issued");
    expect(issuedEntries).toHaveLength(1);
    expect(issuedEntries[0]!.metadata).toEqual({ number: issued!.number, currency: "USD", total: "354.08" });
    expect(await activity(slug, "payment.recorded")).toHaveLength(2);
    expect(await activity(slug, "client.updated")).toEqual([expect.objectContaining({ metadata: { fields: ["billingAddress"] } })]);
  });

  test("a payment recorded by mistake is reversed with a reason, and an unpaid invoice can be voided but keeps its number", async ({ page }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Reversal Works");
    const base = `/${slug}/finance`;
    await createClient(page, slug, "Fabrikam");
    const invoiceId = await createDraft(page, slug, "Fabrikam", [{ description: "Consulting", quantity: "1", unitPrice: "500" }]);
    await issue(page);
    await recordPayment(page, "500");
    await expect(page.getByTestId("invoice-status").filter({ visible: true })).toHaveText("Paid");

    // A reason is required.
    await page.getByRole("button", { name: "Reverse this payment" }).click();
    await page.getByRole("button", { name: "Reverse payment" }).click();
    expect(await invoice(invoiceId)).toMatchObject({ status: "PAID", amount_paid: "500.00" });
    await page.getByLabel("Why is this payment being reversed?").fill("Entered against the wrong invoice");
    await page.getByRole("button", { name: "Reverse payment" }).click();
    await expect(page).toHaveURL(/notice=payment-reversed$/);
    await expect(page.getByTestId("invoice-status").filter({ visible: true })).toHaveText("Issued");
    await expect(page.getByTestId("balance-outstanding").filter({ visible: true })).toHaveText("USD 500.00");
    // The payment is still there, marked, with who and why.
    await expect(page.getByTestId("payment-row").filter({ visible: true })).toHaveCount(1);
    await expect(page.getByTestId("payment-row").filter({ visible: true })).toContainText("Reversed: not counted");
    await expect(page.getByTestId("reversal-details").filter({ visible: true })).toContainText("Entered against the wrong invoice");
    await expect(page.getByRole("button", { name: "Reverse this payment" })).toHaveCount(0);
    expect(await payments(invoiceId)).toEqual([expect.objectContaining({ amount: "500.00", reversed: true })]);
    expect(await invoice(invoiceId)).toMatchObject({ status: "ISSUED", amount_paid: "0.00" });

    // Now nothing is paid, it can be voided. The number stays, and the next invoice gets the next one.
    const number = (await invoice(invoiceId))!.number!;
    await page.getByRole("button", { name: "Void invoice" }).click();
    await page.getByLabel("Why is this invoice being voided?").fill("Wrong client");
    await page.getByRole("button", { name: "Void invoice" }).click();
    await expect(page).toHaveURL(/notice=invoice-voided$/);
    await expect(page.getByTestId("invoice-status").filter({ visible: true })).toHaveText("Void");
    await expect(page.getByTestId("void-notice").filter({ visible: true })).toContainText("Wrong client");
    await expect(page.getByTestId("payment-form").filter({ visible: true })).toHaveCount(0);
    expect(await invoice(invoiceId)).toMatchObject({ status: "VOID", number });

    const second = await createDraft(page, slug, "Fabrikam", [{ description: "Consulting, corrected", quantity: "1", unitPrice: "450" }]);
    await issue(page);
    expect((await invoice(second))!.number).toBe(number.replace(/000001$/, "000002"));
    // The reason for the void is on the invoice, not in the audit log.
    expect((await activity(slug, "invoice.voided"))[0]!.metadata).toEqual({ number });

    // The overview counts neither the void invoice nor the reversed payment.
    await page.goto(base);
    await expect(metric(page, "invoiced")).toHaveText("USD 450.00");
    await expect(metric(page, "payments")).toHaveText("USD 0.00");
    await expect(metric(page, "outstanding")).toHaveText("USD 450.00");

    // A draft can be deleted; it never had a number, so the sequence has no gap.
    const draft = await createDraft(page, slug, "Fabrikam", [{ description: "Abandoned", quantity: "1", unitPrice: "1" }]);
    await page.getByRole("button", { name: "Delete draft" }).click();
    await page.getByRole("button", { name: "Confirm delete" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/finance/invoices\\?notice=invoice-deleted$`));
    expect(await invoice(draft)).toBeUndefined();
    const sequence = await sql<{ next: number }>(`SELECT next_invoice_number AS next FROM organizations WHERE slug = $1`, [slug]);
    expect(sequence[0]?.next).toBe(3);
  });
});

test.describe("expenses", () => {
  test("an employee files expenses, a manager reviews other people's but never their own, and an owner marks one paid", async ({ page, browser }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Expense Makers");
    const manager = await newUser(browser, "Mara Manager");
    const employee = await newUser(browser, "Emil Employee");
    await addMember(slug, manager.email, "MANAGER");
    await addMember(slug, employee.email, "EMPLOYEE");
    const base = `/${slug}/finance`;

    // Nobody can file an expense until a category exists.
    await employee.page.goto(`${base}/expenses/new`);
    await expect(employee.page.getByTestId("no-categories-for-expense").filter({ visible: true })).toBeVisible();
    await createCategory(page, slug, "Travel");

    // 11. The employee: only expenses are offered; the overview is refused in words.
    await employee.page.goto(base);
    await expect(employee.page.getByTestId("permission-denied").filter({ visible: true })).toBeVisible();
    await expect(employee.page.getByTestId("finance-nav").filter({ visible: true }).getByRole("link")).toHaveText(["Expenses"]);
    const lunch = await createExpense(employee.page, slug, "Client lunch", "45.50", "Travel");
    await expect(employee.page.getByTestId("expense-status").filter({ visible: true })).toHaveText("Draft");
    await expect(employee.page.getByTestId("expense-amount").filter({ visible: true })).toHaveText("USD 45.50");
    await submitExpense(employee.page);
    await expect(employee.page.getByTestId("expense-status").filter({ visible: true })).toHaveText("Awaiting approval");
    // 12. No review controls for the employee, and no edit form once submitted.
    await expect(employee.page.getByTestId("review-controls").filter({ visible: true })).toHaveCount(0);
    await expect(employee.page.getByTestId("expense-form").filter({ visible: true })).toHaveCount(0);
    await expect(employee.page.getByTestId("self-review-note").filter({ visible: true })).toContainText("Waiting for a manager");
    const parking = await createExpense(employee.page, slug, "Parking", "9", "Travel");
    await submitExpense(employee.page);

    // 14. The manager's own expense: visible to them, not reviewable by them.
    const snacks = await createExpense(manager.page, slug, "Team snacks", "20", "Travel");
    await submitExpense(manager.page);
    await expect(manager.page.getByTestId("review-controls").filter({ visible: true })).toHaveCount(0);
    await expect(manager.page.getByTestId("self-review-note").filter({ visible: true })).toContainText("your own expense");

    // 13. The manager approves one of the employee's and rejects the other, with a reason.
    await manager.page.goto(`${base}/expenses?scope=all&status=SUBMITTED`);
    await expect(manager.page.getByTestId("expense-row").filter({ visible: true })).toHaveCount(3);
    await manager.page.getByTestId("expense-row").filter({ visible: true }).filter({ hasText: "Client lunch" }).getByRole("link").click();
    await expect(manager.page.getByTestId("expense-owner").filter({ visible: true })).toContainText("Filed by Emil Employee");
    await manager.page.getByRole("button", { name: "Approve", exact: true }).click();
    await manager.page.getByRole("button", { name: "Confirm: approve" }).click();
    await expect(manager.page).toHaveURL(/notice=expense-approved$/);
    await expect(manager.page.getByTestId("expense-status").filter({ visible: true })).toHaveText("Approved");
    // A manager approves but does not pay.
    await expect(manager.page.getByRole("button", { name: "Mark as paid" })).toHaveCount(0);
    await expect(manager.page.getByTestId("awaiting-payment-note").filter({ visible: true })).toBeVisible();
    expect(await expense(lunch)).toMatchObject({ status: "APPROVED", reviewer_email: manager.email, submitter_email: employee.email });

    await manager.page.goto(`${base}/expenses/${parking}`);
    await manager.page.getByRole("button", { name: "Reject", exact: true }).click();
    await manager.page.getByLabel("Why is it rejected?").fill("No receipt attached");
    await manager.page.getByRole("button", { name: "Reject expense" }).click();
    await expect(manager.page).toHaveURL(/notice=expense-rejected$/);
    expect(await expense(parking)).toMatchObject({ status: "REJECTED", rejection_reason: "No receipt attached" });

    // The employee sees why, reopens, corrects and resubmits.
    await employee.page.goto(`${base}/expenses/${parking}`);
    await expect(employee.page.getByTestId("rejection-reason").filter({ visible: true })).toContainText("No receipt attached");
    await employee.page.getByRole("button", { name: "Reopen as a draft" }).click();
    await expect(employee.page).toHaveURL(/notice=expense-reopened$/);
    await employee.page.getByTestId("expense-form").filter({ visible: true }).getByLabel(/^Amount/).fill("8.00");
    await employee.page.getByTestId("expense-form").filter({ visible: true }).getByLabel("Receipt reference").fill("R-1042");
    await employee.page.getByRole("button", { name: "Save draft" }).click();
    await expect(employee.page).toHaveURL(/notice=expense-saved$/);
    await submitExpense(employee.page);
    expect(await expense(parking)).toMatchObject({ status: "SUBMITTED", amount: "8.00", reviewer_email: null, rejection_reason: null });

    // The employee's list holds only their own.
    await employee.page.goto(`${base}/expenses?scope=all`);
    await expect(employee.page.getByTestId("expense-row").filter({ visible: true })).toHaveCount(2);
    await expect(employee.page.getByTestId("expense-list").filter({ visible: true })).not.toContainText("Team snacks");

    // 15. The owner marks the approved one paid.
    await page.goto(`${base}/expenses/${lunch}`);
    await page.getByRole("button", { name: "Mark as paid" }).click();
    await page.getByRole("button", { name: "Confirm: mark as paid" }).click();
    await expect(page).toHaveURL(/notice=expense-paid$/);
    await expect(page.getByTestId("expense-status").filter({ visible: true })).toHaveText("Paid");
    await expect(page.getByTestId("paid-note").filter({ visible: true })).toBeVisible();
    expect(await expense(lunch)).toMatchObject({ status: "PAID", paid: true });

    // 16. The overview adds up what is stored: paid 45.50; awaiting approval 20 + 8; nothing approved and unpaid.
    await page.goto(base);
    await expect(page.getByTestId("currency-overview").filter({ visible: true })).toHaveCount(1);
    await expect(metric(page, "paid-expenses")).toHaveText("USD 45.50");
    await expect(metric(page, "pending-expenses")).toHaveText("USD 28.00");
    await expect(metric(page, "approved-expenses")).toHaveText("USD 0.00");
    await expect(metric(page, "invoiced")).toHaveText("USD 0.00");
    // The owner approves the manager's; the figures move accordingly. The manager sees the same overview.
    await page.goto(`${base}/expenses/${snacks}`);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByRole("button", { name: "Confirm: approve" }).click();
    await expect(page).toHaveURL(/notice=expense-approved$/);
    await manager.page.goto(base);
    await expect(metric(manager.page, "approved-expenses")).toHaveText("USD 20.00");
    await expect(metric(manager.page, "pending-expenses")).toHaveText("USD 8.00");
    // A period that contains nothing shows nothing for the period-bound figures, and the same "as of now" figures.
    await manager.page.goto(`${base}?from=2001-01-01&to=2001-12-31`);
    await expect(metric(manager.page, "paid-expenses")).toHaveText("USD 0.00");
    await expect(metric(manager.page, "approved-expenses")).toHaveText("USD 0.00");
    await expect(metric(manager.page, "pending-expenses")).toHaveText("USD 8.00");
    await expect(manager.page.getByTestId("overview-period").filter({ visible: true })).toContainText("1 Jan 2001 to 31 Dec 2001");

    // An archived category takes no new expenses; the ones filed under it keep it.
    await page.goto(`${base}/expenses/categories`);
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page.getByRole("button", { name: "Confirm archive" }).click();
    await expect(page).toHaveURL(/notice=category-archived$/);
    await employee.page.goto(`${base}/expenses/new`);
    await expect(employee.page.getByTestId("no-categories-for-expense").filter({ visible: true })).toBeVisible();
    await employee.page.goto(`${base}/expenses/${lunch}`);
    await expect(employee.page.getByTestId("expense-details").filter({ visible: true })).toContainText("Travel (archived)");

    await closeAll(manager, employee);
  });
});

test.describe("lists", () => {
  test("filters live in the URL, lists are paginated by the server, and a search cannot be widened with wildcards", async ({ page }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Long Lists Ltd");
    const base = `/${slug}/finance`;
    const alpha = await createClient(page, slug, "Alpha Co");
    await createClient(page, slug, "Beta Ltd");
    await seedDraftInvoices(slug, alpha, 27);
    const issuedId = await createDraft(page, slug, "Beta Ltd", [{ description: "Retainer", quantity: "1", unitPrice: "1200" }]);
    await issue(page);
    const number = (await invoice(issuedId))!.number!;

    const filter = page.getByRole("search", { name: "Filter invoices" });
    const rows = page.getByTestId("invoice-row").filter({ visible: true });

    // 17. Two pages of 25.
    await page.goto(`${base}/invoices`);
    await expect(page.getByTestId("invoice-count").filter({ visible: true })).toHaveText("Showing 1–25 of 28");
    await expect(rows).toHaveCount(25);
    await page.getByTestId("invoice-pagination").filter({ visible: true }).getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/\/invoices\?page=2$/);
    await expect(page.getByTestId("invoice-count").filter({ visible: true })).toHaveText("Showing 26–28 of 28");
    await expect(rows).toHaveCount(3);
    await expect(page.getByTestId("invoice-pagination").filter({ visible: true }).getByRole("link", { name: "Next" })).toHaveCount(0);
    // A page that does not exist is the last one, not an error.
    await page.goto(`${base}/invoices?page=999`);
    await expect(page.getByTestId("invoice-count").filter({ visible: true })).toHaveText("Showing 26–28 of 28");

    // Status filter, kept in the URL and restored from it.
    await page.goto(`${base}/invoices`);
    await filter.getByLabel("Status").selectOption("ISSUED");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/view=ISSUED/);
    await expect(rows).toHaveCount(1);
    await expect(rows.getByTestId("invoice-number").filter({ visible: true })).toHaveText(number);
    await page.reload();
    await expect(filter.getByLabel("Status")).toHaveValue("ISSUED");
    await expect(rows).toHaveCount(1);

    // Derived views: outstanding yes, overdue no (it is due in 2099).
    await page.goto(`${base}/invoices?view=OUTSTANDING`);
    await expect(rows).toHaveCount(1);
    await page.goto(`${base}/invoices?view=OVERDUE`);
    await expect(page.getByTestId("no-matching-invoices").filter({ visible: true })).toBeVisible();
    // An unknown filter value is ignored rather than trusted.
    await page.goto(`${base}/invoices?view=EVERYTHING&sort=sideways&client=nonsense`);
    await expect(page.getByTestId("invoice-count").filter({ visible: true })).toHaveText("Showing 1–25 of 28");

    // Client filter keeps its value across pages.
    await page.goto(`${base}/invoices`);
    await filter.getByLabel("Client", { exact: true }).selectOption({ label: "Alpha Co" });
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId("invoice-count").filter({ visible: true })).toHaveText("Showing 1–25 of 27");
    await page.getByTestId("invoice-pagination").filter({ visible: true }).getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(new RegExp(`client=${alpha}`));
    await expect(page).toHaveURL(/page=2/);
    await expect(page.getByTestId("invoice-count").filter({ visible: true })).toHaveText("Showing 26–27 of 27");
    await filter.getByRole("link", { name: "Clear" }).click();
    await expect(page).toHaveURL(new RegExp(`/${slug}/finance/invoices$`));
    await expect(filter.getByLabel("Client", { exact: true })).toHaveValue("");

    // Search by number and by client; "%" and "_" are literal characters.
    for (const [term, count] of [[number, 1], ["beta", 1], ["%", 0], ["_", 0]] as const) {
      await page.goto(`${base}/invoices?q=${encodeURIComponent(term)}`);
      if (count === 0) await expect(page.getByTestId("no-matching-invoices").filter({ visible: true })).toBeVisible();
      else await expect(rows).toHaveCount(count);
    }

    // Sorting: the oldest first puts the issued invoice (created last) on the last page.
    await page.goto(`${base}/invoices`);
    await expect(rows.first().getByTestId("invoice-number").filter({ visible: true })).toHaveText(number);
    await filter.getByLabel("Sort").selectOption("oldest");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/sort=oldest/);
    await expect(rows.first().getByTestId("invoice-number").filter({ visible: true })).toHaveText("Draft (no number yet)");

    // Clients: search, archive, and what archiving changes.
    const clientFilter = page.getByRole("search", { name: "Filter clients" });
    await page.goto(`${base}/clients`);
    await expect(page.getByTestId("client-count").filter({ visible: true })).toHaveText("Showing 1–2 of 2");
    await clientFilter.getByLabel("Search by name, company or email").fill("beta");
    await clientFilter.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/q=beta/);
    await expect(page.getByTestId("client-row").filter({ visible: true })).toHaveCount(1);
    await page.getByTestId("client-row").filter({ visible: true }).getByRole("link").click();
    await page.getByRole("button", { name: "Archive client" }).click();
    await page.getByRole("button", { name: "Confirm archive" }).click();
    await expect(page).toHaveURL(/notice=client-archived$/);
    await expect(page.getByTestId("client-archived-badge").filter({ visible: true })).toBeVisible();
    await expect(page.getByTestId("client-form").filter({ visible: true })).toHaveCount(0);
    // Their invoice is untouched and still listed on their page.
    await expect(page.getByTestId("client-invoice-list").filter({ visible: true })).toContainText(number);
    expect(await invoice(issuedId)).toMatchObject({ status: "ISSUED", client_name: "Beta Ltd" });
    expect(await client(slug, "Beta Ltd")).toMatchObject({ archived: true });
    await page.goto(`${base}/clients`);
    await expect(page.getByTestId("client-row").filter({ visible: true })).toHaveCount(1);
    await page.goto(`${base}/clients?show=archived`);
    await expect(page.getByTestId("client-row").filter({ visible: true })).toHaveCount(1);
    await expect(page.getByTestId("client-row").filter({ visible: true })).toContainText("Beta Ltd");
    // An archived client is not offered for a new invoice.
    await page.goto(`${base}/invoices/new`);
    await expect(page.getByTestId("invoice-form").filter({ visible: true }).getByLabel("Client", { exact: true }).locator("option")).toHaveText(["Choose a client", "Alpha Co"]);
  });
});

test.describe("who may see and do what", () => {
  test("pages answer with real status codes, and forged requests change nothing", async ({ page, browser }) => {
    test.slow();
    test.setTimeout(300_000);
    const { email: ownerEmail } = await registerAndVerify(page);
    const slug = await createOrganization(page, "Victim Holdings");
    const manager = await newUser(browser, "Mara Manager");
    const employee = await newUser(browser, "Emil Employee");
    const foreign = await newUser(browser, "Fiona Foreign");
    await addMember(slug, manager.email, "MANAGER");
    await addMember(slug, employee.email, "EMPLOYEE");
    const foreignSlug = await createOrganization(foreign.page, "Foreign Works");
    const base = `/${slug}/finance`;

    const clientId = await createClient(page, slug, "Victim Secret Client", "1 Secret Lane");
    const invoiceId = await createDraft(page, slug, "Victim Secret Client", [{ description: "Secret project", quantity: "1", unitPrice: "100" }]);
    await issue(page);
    const number = (await invoice(invoiceId))!.number!;
    await createCategory(page, slug, "General");
    const ownersExpense = await createExpense(page, slug, "Owner draft expense", "5", "General");
    const employeesExpense = await createExpense(employee.page, slug, "Employee expense", "30", "General");
    await submitExpense(employee.page);
    const managersExpense = await createExpense(manager.page, slug, "Manager expense", "40", "General");
    await submitExpense(manager.page);

    const invoicePath = `${base}/invoices/${invoiceId}`;
    const records = [invoicePath, `${invoicePath}/print`, `${base}/clients/${clientId}`];

    // 18–19. Real status codes.
    for (const path of [...records, `${base}/expenses/${employeesExpense}`, `${base}/expenses/${managersExpense}`, base, `${base}/invoices`, `${base}/clients`]) {
      expect(await status({ page }, path), `owner ${path}`).toBe(200);
      expect(await status(manager, path), `manager ${path}`).toBe(200);
      expect(await status(foreign, path), `foreign ${path}`).toBe(404);
    }
    // Those who review expenses may see every expense, drafts included; an employee may not.
    expect(await status(manager, `${base}/expenses/${ownersExpense}`)).toBe(200);
    // The employee: no client, invoice or print view, and nobody else's expense. Their own is theirs.
    for (const path of [...records, `${invoicePath}/edit`, `${base}/expenses/${managersExpense}`, `${base}/expenses/${ownersExpense}`]) {
      expect(await status(employee, path), `employee ${path}`).toBe(404);
    }
    expect(await status(employee, `${base}/expenses/${employeesExpense}`)).toBe(200);
    // Records that do not exist, ids of the wrong kind, and another organization's ids through one's own.
    for (const path of [`${base}/invoices/${MISSING}`, `${base}/invoices/${MISSING}/print`, `${base}/clients/${invoiceId}`, `${base}/invoices/${clientId}/print`, `${base}/expenses/${MISSING}`]) {
      expect(await status({ page }, path), `owner ${path}`).toBe(404);
    }
    for (const path of [`/${foreignSlug}/finance/invoices/${invoiceId}`, `/${foreignSlug}/finance/invoices/${invoiceId}/print`, `/${foreignSlug}/finance/clients/${clientId}`, `/${foreignSlug}/finance/expenses/${employeesExpense}`]) {
      expect(await status(foreign, path), `foreign ${path}`).toBe(404);
    }
    const navigation = await employee.page.goto(`${invoicePath}/print`);
    expect(navigation?.status()).toBe(404);
    await expect(employee.page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    // The list pages an employee can reach say so, and contain none of the data.
    for (const path of [base, `${base}/invoices`, `${base}/clients`, `${base}/invoices/new`, `${base}/expenses/categories`]) {
      const response = await employee.page.request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(200);
      const body = await response.text();
      expect(body, path).not.toContain("Victim Secret Client");
      expect(body, path).not.toContain(number);
      expect(body, path).not.toContain("Secret project");
      await employee.page.goto(path);
      await expect(employee.page.getByTestId("permission-denied").filter({ visible: true }), path).toBeVisible();
    }
    // A manager reads but is offered no way to change invoices, record payments or manage categories.
    await manager.page.goto(invoicePath);
    await expect(manager.page.getByTestId("invoice-read-only").filter({ visible: true })).toBeVisible();
    await expect(manager.page.getByTestId("payment-form").filter({ visible: true })).toHaveCount(0);
    await expect(manager.page.getByRole("button", { name: "Void invoice" })).toHaveCount(0);
    await manager.page.goto(`${base}/expenses/categories`);
    await expect(manager.page.getByTestId("permission-denied").filter({ visible: true })).toBeVisible();
    await manager.page.goto(`${base}/clients`);
    await expect(manager.page.getByTestId("clients-read-only").filter({ visible: true })).toBeVisible();
    await expect(manager.page.getByTestId("client-form").filter({ visible: true })).toHaveCount(0);
    // Signed out: sign-in, whether or not the record exists.
    const anonymous = await browser.newContext();
    for (const path of [invoicePath, `${invoicePath}/print`, `${base}/invoices/${MISSING}/print`, `${base}/expenses/${employeesExpense}`, base]) {
      const response = await anonymous.request.get(path, { maxRedirects: 0 });
      expect(response.status(), `signed out ${path}`).toBe(307);
      expect(response.headers().location).toContain("/sign-in?next=");
    }
    await anonymous.close();

    // --- Forged Server Actions -------------------------------------------------
    const responses = [];

    // The owner's genuine payment request.
    await page.goto(invoicePath);
    const paymentRequest = await captureAction(page, invoicePath, () => recordPayment(page, "10"));
    await expect(page).toHaveURL(/notice=payment-recorded$/);
    expect(await invoice(invoiceId)).toMatchObject({ amount_paid: "10.00", status: "PARTIALLY_PAID" });

    // Replayed by people who may not record payments.
    responses.push(await replayAction(manager.context, paymentRequest, { amount: "5" }));
    const byEmployee = await replayAction(employee.context, paymentRequest, { amount: "5" });
    const byForeign = await replayAction(foreign.context, paymentRequest, { amount: "5" });
    expect(byEmployee.status()).toBe(404);
    expect(byForeign.status()).toBe(404);
    // The foreign owner, through their own organization, naming the victim's invoice and then the victim's organization.
    const foreignPage = `/${foreignSlug}/finance/invoices`;
    responses.push(await replayAction(foreign.context, paymentRequest, { orgSlug: foreignSlug, amount: "5" }, foreignPage));
    responses.push(await replayAction(foreign.context, paymentRequest, { amount: "5" }, foreignPage));
    // The owner, with amounts that must be refused: over the balance by a cent, zero, negative, exponent, a float artefact, absurd.
    for (const amount of ["90.01", "0", "-5", "1e1", "0.1000000000000000055", "99999999999", "ten"]) {
      responses.push(await replayAction(page.context(), paymentRequest, { amount }));
    }
    // A method that is not on the list.
    responses.push(await replayAction(page.context(), paymentRequest, { amount: "5", method: "WIRE_TO_ATTACKER" }));
    expect(await invoice(invoiceId)).toMatchObject({ amount_paid: "10.00", status: "PARTIALLY_PAID" });
    expect(await payments(invoiceId)).toHaveLength(1);
    // Control: the same replay, valid, with the owner's session, does record a payment.
    await replayAction(page.context(), paymentRequest, { amount: "5" });
    expect(await invoice(invoiceId)).toMatchObject({ amount_paid: "15.00" });

    // Approval. The manager's genuine approval of the employee's expense...
    const employeesPath = `${base}/expenses/${employeesExpense}`;
    const managersPath = `${base}/expenses/${managersExpense}`;
    await manager.page.goto(employeesPath);
    const approveRequest = await captureAction(manager.page, employeesPath, async () => {
      await manager.page.getByRole("button", { name: "Approve", exact: true }).click();
      await manager.page.getByRole("button", { name: "Confirm: approve" }).click();
    });
    await expect(manager.page).toHaveURL(/notice=expense-approved$/);
    // ...replayed by the manager on their own expense, and by the employee on anything.
    responses.push(await replayAction(manager.context, approveRequest, { expenseId: managersExpense }, managersPath));
    expect(await expense(managersExpense)).toMatchObject({ status: "SUBMITTED", reviewer_email: null });
    const secondOfEmployee = await createExpense(employee.page, slug, "Second employee expense", "12", "General");
    await submitExpense(employee.page);
    const secondPath = `${base}/expenses/${secondOfEmployee}`;
    responses.push(await replayAction(employee.context, approveRequest, { expenseId: secondOfEmployee }, secondPath));
    expect((await replayAction(employee.context, approveRequest, { expenseId: managersExpense }, managersPath)).status()).toBe(404);
    expect(await expense(secondOfEmployee)).toMatchObject({ status: "SUBMITTED", reviewer_email: null });
    expect(await expense(managersExpense)).toMatchObject({ status: "SUBMITTED" });
    // Control: the owner replays it on the manager's expense, which is somebody else's for the owner.
    await replayAction(page.context(), approveRequest, { expenseId: managersExpense }, managersPath);
    expect(await expense(managersExpense)).toMatchObject({ status: "APPROVED", reviewer_email: ownerEmail.toLowerCase() });

    // Marking paid: the owner's genuine request, replayed by the manager on their own approved expense.
    await page.goto(employeesPath);
    const payRequest = await captureAction(page, employeesPath, async () => {
      await page.getByRole("button", { name: "Mark as paid" }).click();
      await page.getByRole("button", { name: "Confirm: mark as paid" }).click();
    });
    await expect(page).toHaveURL(/notice=expense-paid$/);
    responses.push(await replayAction(manager.context, payRequest, { expenseId: managersExpense }, managersPath));
    expect(await expense(managersExpense)).toMatchObject({ status: "APPROVED", paid: false });
    // A paid expense is final: approving it again changes nothing.
    responses.push(await replayAction(manager.context, approveRequest));
    expect(await expense(employeesExpense)).toMatchObject({ status: "PAID", reviewer_email: manager.email });

    // Categories: the owner's genuine request, replayed by the manager and the employee.
    const categoriesPath = `${base}/expenses/categories`;
    await page.goto(categoriesPath);
    const categoryRequest = await captureAction(page, categoriesPath, async () => {
      const form = page.getByTestId("category-form").filter({ visible: true });
      await form.getByLabel("Category name").fill("Captured Category");
      await form.getByRole("button", { name: "Create category" }).click();
    });
    await expect(page).toHaveURL(/notice=category-created$/);
    responses.push(await replayAction(manager.context, categoryRequest, { name: "Forged By Manager" }));
    responses.push(await replayAction(employee.context, categoryRequest, { name: "Forged By Employee" }));
    const names = (await sql<{ name: string }>(`SELECT c.name FROM expense_categories c JOIN organizations o ON o.id = c.organization_id WHERE o.slug = $1 ORDER BY c.name`, [slug])).map((row) => row.name);
    expect(names).toEqual(["Captured Category", "General"]);

    // No response describes the database.
    for (const response of responses) {
      const body = await response.text();
      expect(body).not.toMatch(LEAK);
      expect(body).not.toContain("1 Secret Lane");
    }

    // After suspension the manager loses all of it at once, pages and actions alike.
    await sql(`UPDATE organization_members m SET status = 'SUSPENDED' FROM users u WHERE u.id = m.user_id AND u.email = $1 AND m.organization_id = (SELECT id FROM organizations WHERE slug = $2)`, [manager.email.toLowerCase(), slug]);
    for (const path of [...records, base, managersPath]) expect(await status(manager, path), `suspended ${path}`).toBe(404);
    expect((await replayAction(manager.context, approveRequest, { expenseId: secondOfEmployee }, secondPath)).status()).toBe(404);
    expect(await expense(secondOfEmployee)).toMatchObject({ status: "SUBMITTED" });
    // And after removal, the employee loses even their own expense.
    await sql(`UPDATE organization_members m SET status = 'REMOVED' FROM users u WHERE u.id = m.user_id AND u.email = $1 AND m.organization_id = (SELECT id FROM organizations WHERE slug = $2)`, [employee.email.toLowerCase(), slug]);
    expect(await status(employee, secondPath)).toBe(404);
    expect(await status(employee, `${base}/expenses`)).toBe(404);

    await closeAll(manager, employee, foreign);
  });
});

test.describe("page health", () => {
  test("finance pages render without client-side errors, light and dark, on a phone", async ({ page, browser }) => {
    test.slow();
    await registerAndVerify(page);
    const slug = await createOrganization(page, "Healthy Finance");
    const base = `/${slug}/finance`;
    const clientId = await createClient(page, slug, "A client with a deliberately long name to test how it wraps on a narrow screen", "A long address line that goes on and on, Building 4, Floor 12");
    const draftId = await createDraft(page, slug, "A client with a deliberately long name to test how it wraps on a narrow screen", [
      { description: "A line item with a long description that should wrap inside its cell rather than push the page wider", quantity: "12.5", unitPrice: "1234567.89" },
      { description: "Second line", quantity: "1", unitPrice: "0.01" },
    ]);
    const issuedId = await createDraft(page, slug, "A client with a deliberately long name to test how it wraps on a narrow screen", [{ description: "Work", quantity: "1", unitPrice: "2500000" }], { taxRate: "7.5" });
    await issue(page);
    await recordPayment(page, "1000");
    await expect(page).toHaveURL(/notice=payment-recorded$/);
    await createCategory(page, slug, "A category with quite a long name for a narrow screen");
    const expenseId = await createExpense(page, slug, "An expense with a long title that should wrap rather than overflow the screen", "250", "A category with quite a long name for a narrow screen");

    const errors: string[] = [];
    const watch = (target: Page) => {
      target.on("pageerror", (error) => errors.push(error.message));
      target.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
    };
    const paths = [
      base,
      `${base}/clients`,
      `${base}/clients/${clientId}`,
      `${base}/invoices`,
      `${base}/invoices/new`,
      `${base}/invoices/${draftId}`,
      `${base}/invoices/${draftId}/edit`,
      `${base}/invoices/${issuedId}`,
      `${base}/invoices/${issuedId}/print`,
      `${base}/expenses`,
      `${base}/expenses/new`,
      `${base}/expenses/${expenseId}`,
      `${base}/expenses/categories`,
    ];

    // 20. A phone, in both themes.
    for (const colorScheme of ["light", "dark"] as const) {
      const phone = await browser.newContext({ viewport: { width: 375, height: 740 }, colorScheme });
      await phone.addCookies(await page.context().cookies());
      const phonePage = await phone.newPage();
      watch(phonePage);
      for (const path of paths) {
        await phonePage.goto(path);
        await phonePage.waitForLoadState("networkidle");
        await expect(phonePage.getByRole("heading", { level: 1 })).toBeVisible();
        expect(await phonePage.evaluate(() => document.documentElement.scrollWidth), `${colorScheme} ${path}`).toBeLessThanOrEqual(375);
        expect(await phonePage.evaluate(() => document.documentElement.style.colorScheme), `${colorScheme} ${path}`).toBe(colorScheme);
      }
      // Large amounts are shown whole, grouped, with their currency. 2,500,000 + 7.5% = 2,687,500.
      await phonePage.goto(`${base}/invoices/${issuedId}`);
      await expect(phonePage.getByTestId("balance-total").filter({ visible: true })).toHaveText("USD 2,687,500.00");
      await expect(phonePage.getByTestId("balance-outstanding").filter({ visible: true })).toHaveText("USD 2,686,500.00");
      // Controls are reachable and usable at this width.
      await phonePage.goto(`${base}/invoices`);
      await phonePage.getByRole("search", { name: "Filter invoices" }).getByLabel("Status").selectOption("DRAFT");
      await phonePage.getByRole("search", { name: "Filter invoices" }).getByRole("button", { name: "Apply" }).click();
      await expect(phonePage.getByTestId("invoice-row").filter({ visible: true })).toHaveCount(1);
      await expect(phonePage.getByRole("navigation", { name: "Organization" }).getByRole("link", { name: "Finance" })).toHaveAttribute("aria-current", "page");
      await expect(phonePage.getByTestId("finance-nav").filter({ visible: true }).getByRole("link", { name: "Invoices" })).toHaveAttribute("aria-current", "page");
      await phone.close();
    }

    watch(page);
    for (const path of paths) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
    // Status is said in words and marked with an icon, not carried by colour alone.
    await page.goto(`${base}/invoices`);
    const badges = page.getByTestId("invoice-status").filter({ visible: true });
    await expect(badges).toHaveText(["Partially paid", "Draft"]);
    for (const badge of await badges.all()) await expect(badge.locator("svg")).toHaveCount(1);

    // Keyboard: the invoice form is operable without a mouse.
    await page.goto(`${base}/invoices/new`);
    // Wait until the page is interactive: a key press before hydration would go nowhere.
    await page.waitForLoadState("networkidle");
    const add = page.getByTestId("add-invoice-line").filter({ visible: true });
    await add.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("invoice-line").filter({ visible: true })).toHaveCount(2);
    await page.getByRole("button", { name: "Remove line 2" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("invoice-line").filter({ visible: true })).toHaveCount(1);

    expect(errors).toEqual([]);
  });
});
