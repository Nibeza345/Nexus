import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestPool, expectRejected, Fixtures, SqlState } from "./support/database";

/**
 * What the database itself guarantees about financial records, whoever
 * writes to it. Raw SQL on purpose: no service, no Prisma.
 */

let pool: pg.Pool;
let fixtures: Fixtures;

beforeAll(() => {
  pool = createTestPool();
  pool.options.max = 8;
  fixtures = new Fixtures(pool);
});
afterAll(async () => {
  await pool.end();
});

const fk = (constraint: string) => ({ code: SqlState.foreignKeyViolation, constraint });
const check = (constraint: string) => ({ code: SqlState.checkViolation, constraint });
const ISSUED_IMMUTABLE = { code: SqlState.issuedInvoiceImmutable };
const PAYMENT_IMMUTABLE = { code: SqlState.paymentImmutable };
const INCONSISTENT = { code: SqlState.invoiceInconsistent };
const EXPENSE_IMMUTABLE = { code: SqlState.expenseImmutable };

type Org = { id: string; owner: { id: string } };
const row = async (table: string, id: string) => (await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows[0];
const update = (table: string, id: string, set: string, params: unknown[] = []) =>
  pool.query(`UPDATE ${table} SET ${set} WHERE id = $1`, [id, ...params]);
const insertPayment = (client: pg.Pool | pg.PoolClient, org: Org, invoiceId: string, amount: number, currency = "USD") =>
  client.query(
    `INSERT INTO payments (id, organization_id, invoice_id, currency, amount, paid_on, method, recorded_by_member_id)
     VALUES ($1, $2, $3, $4, $5, '2026-12-02', 'CASH', $6)`,
    [randomUUID(), org.id, invoiceId, currency, amount, org.owner.id],
  );
const lockWaiters = async () =>
  (await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n;

describe("financial records cannot reach into another organization", () => {
  it("an invoice's client and creator belong to its organization", async () => {
    const { a, b } = await fixtures.twoTenants();
    const foreignClient = await fixtures.client(b);
    const ownClient = await fixtures.client(a);
    const insert = (clientId: string, creator: string) =>
      pool.query(
        `INSERT INTO invoices (id, organization_id, client_id, currency, created_by_member_id, updated_at) VALUES ($1, $2, $3, 'USD', $4, now())`,
        [randomUUID(), a.id, clientId, creator],
      );

    await expectRejected(insert(foreignClient.id, a.owner.id), fk("invoices_organization_id_client_id_fkey"));
    await expectRejected(insert(ownClient.id, b.owner.id), fk("invoices_organization_id_created_by_member_id_fkey"));
    await expect(insert(ownClient.id, a.owner.id)).resolves.toBeDefined();
  });

  it("a line and a payment belong to an invoice of the same organization", async () => {
    const { a, b } = await fixtures.twoTenants();
    const foreign = await fixtures.invoice(b, { issued: true });
    const foreignDraft = await fixtures.invoice(b);

    await expectRejected(
      pool.query(
        `INSERT INTO invoice_items (id, organization_id, invoice_id, position, description, quantity, unit_price, line_total) VALUES ($1, $2, $3, 2, 'Smuggled', 1, 1, 1)`,
        [randomUUID(), a.id, foreignDraft.id],
      ),
      fk("invoice_items_organization_id_invoice_id_fkey"),
    );
    // Claiming organization A for a payment on B's invoice, and recording it as a member of A on B's invoice.
    await expectRejected(insertPayment(pool, a, foreign.id, 10), fk("payments_organization_id_invoice_id_currency_fkey"));
    await expectRejected(insertPayment(pool, { id: b.id, owner: a.owner }, foreign.id, 10), fk("payments_organization_id_recorded_by_member_id_fkey"));
    expect((await row("invoices", foreign.id)).amount_paid).toBe("0.00");
  });

  it("a payment is in its invoice's currency: the currency is part of the key", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });

    await expectRejected(insertPayment(pool, a, invoice.id, 10, "EUR"), fk("payments_organization_id_invoice_id_currency_fkey"));
    await expectRejected(insertPayment(pool, a, invoice.id, 10, "usd"), { code: SqlState.checkViolation });
  });

  it("an expense's category, submitter, reviewer and payer belong to its organization", async () => {
    const { a, b } = await fixtures.twoTenants();
    const foreignCategory = await fixtures.expenseCategory(b.id);
    const ownCategory = await fixtures.expenseCategory(a.id);
    const insert = (categoryId: string, submitter: string) =>
      pool.query(
        `INSERT INTO expenses (id, organization_id, title, amount, currency, category_id, expense_date, submitted_by_member_id, updated_at)
         VALUES ($1, $2, 'Taxi', 10, 'USD', $3, '2026-12-01', $4, now())`,
        [randomUUID(), a.id, categoryId, submitter],
      );

    await expectRejected(insert(foreignCategory.id, a.owner.id), fk("expenses_organization_id_category_id_fkey"));
    await expectRejected(insert(ownCategory.id, b.owner.id), fk("expenses_organization_id_submitted_by_member_id_fkey"));

    const expense = await fixtures.expense(a);
    await expectRejected(
      update("expenses", expense.id, `status = 'APPROVED', submitted_at = now(), reviewed_at = now(), reviewer_member_id = $2`, [b.owner.id]),
      fk("expenses_organization_id_reviewer_member_id_fkey"),
    );
  });

  it("clients and categories of one organization are not unique against another's", async () => {
    const { a, b } = await fixtures.twoTenants();
    await fixtures.expenseCategory(a.id, { name: "Travel" });
    await expectRejected(fixtures.expenseCategory(a.id, { name: "TRAVEL" }), { code: SqlState.uniqueViolation });
    await expect(fixtures.expenseCategory(b.id, { name: "Travel" })).resolves.toBeDefined();
    // Two clients may share a name, even within one organization.
    await fixtures.client(a, { name: "Acme" });
    await expect(fixtures.client(a, { name: "Acme" })).resolves.toBeDefined();
  });
});

describe("an invoice's figures agree with each other", () => {
  it("total is subtotal minus discount plus tax; nothing is negative; discount and payments are capped", async () => {
    const { a } = await fixtures.twoTenants();
    const draft = await fixtures.invoice(a);
    const amounts = check("invoices_amounts_check");

    await expectRejected(update("invoices", draft.id, "total = 5000"), amounts); // a total the figures do not justify
    await expectRejected(update("invoices", draft.id, "total = 99.99"), amounts);
    await expectRejected(update("invoices", draft.id, "discount = 100.01, total = -0.01"), amounts);
    await expectRejected(update("invoices", draft.id, "tax_amount = -1, total = 99"), amounts);
    await expectRejected(update("invoices", draft.id, "tax_amount = 18, total = 118"), amounts); // tax without a rate
    await expectRejected(update("invoices", draft.id, "tax_rate = 100.001, tax_amount = 18, total = 118"), amounts);
    await expectRejected(update("invoices", draft.id, "tax_rate = -1"), amounts);
    await expect(update("invoices", draft.id, "discount = 10, tax_rate = 18, tax_amount = 16.20, total = 106.20")).resolves.toBeDefined();
  });

  it("dates, currency and number have to make sense", async () => {
    const { a } = await fixtures.twoTenants();
    const draft = await fixtures.invoice(a);

    await expectRejected(update("invoices", draft.id, "issue_date = '2026-12-10', due_date = '2026-12-09'"), check("invoices_dates_check"));
    await expectRejected(update("invoices", draft.id, "currency = 'usd'"), check("invoices_currency_check"));
    await expectRejected(update("invoices", draft.id, "currency = 'US'"), { code: SqlState.checkViolation });
    await expectRejected(update("invoices", draft.id, "number = 'INV-1'"), { code: SqlState.checkViolation });
  });

  it("a line has a positive quantity, a non-negative price and a real description", async () => {
    const { a } = await fixtures.twoTenants();
    const draft = await fixtures.invoice(a);
    const values = check("invoice_items_values_check");

    await expectRejected(update("invoice_items", draft.itemId, "quantity = 0"), values);
    await expectRejected(update("invoice_items", draft.itemId, "quantity = -1"), values);
    await expectRejected(update("invoice_items", draft.itemId, "unit_price = -0.01"), values);
    await expectRejected(update("invoice_items", draft.itemId, "line_total = -1"), values);
    await expectRejected(update("invoice_items", draft.itemId, "description = '  '"), values);
  });
});

describe("an invoice's status is not a free label", () => {
  it("a draft has no number, no issue stamp and nothing paid", async () => {
    const { a } = await fixtures.twoTenants();
    const draft = await fixtures.invoice(a);
    const status = check("invoices_status_check");

    await expectRejected(update("invoices", draft.id, "number = 'INV-2026-000001'"), status);
    await expectRejected(update("invoices", draft.id, "issued_at = now()"), status);
    await expectRejected(update("invoices", draft.id, "amount_paid = 10"), status);
    await expectRejected(update("invoices", draft.id, "voided_at = now(), void_reason = 'x'"), status);
  });

  it("an invoice cannot be marked issued without a number, dates, a client snapshot and a positive total", async () => {
    const { a } = await fixtures.twoTenants();
    const status = check("invoices_status_check");
    const full = "status = 'ISSUED', number = 'INV-2026-000777', issued_at = now(), issue_date = '2026-12-01', due_date = '2026-12-31', client_name = 'C'";

    for (const missing of ["number = 'INV-2026-000777', ", "issued_at = now(), ", "issue_date = '2026-12-01', ", "due_date = '2026-12-31', ", ", client_name = 'C'"]) {
      const draft = await fixtures.invoice(a);
      await expectRejected(update("invoices", draft.id, full.replace(missing, missing.startsWith(",") ? "" : "")), status);
    }
    // A zero-total invoice cannot be issued.
    const free = await fixtures.invoice(a);
    await expectRejected(update("invoices", free.id, `discount = 100, total = 0, ${full}`), status);
  });

  it("paid, partially paid and issued follow from the amount paid; nobody can simply declare an invoice paid", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });
    const status = check("invoices_status_check");

    await expectRejected(update("invoices", invoice.id, "status = 'PAID'"), status);
    await expectRejected(update("invoices", invoice.id, "status = 'PARTIALLY_PAID'"), status);
    // Declaring the money received as well, with no payment behind it, fails at COMMIT instead.
    await expectRejected(update("invoices", invoice.id, "status = 'PAID', amount_paid = 100"), INCONSISTENT);
    await expectRejected(update("invoices", invoice.id, "status = 'PARTIALLY_PAID', amount_paid = 100"), status);
    await expectRejected(update("invoices", invoice.id, "amount_paid = 100.01"), check("invoices_amounts_check"));
    expect(await row("invoices", invoice.id)).toMatchObject({ status: "ISSUED", amount_paid: "0.00" });
  });

  it("a void invoice has nothing paid, a time and a reason", async () => {
    const { a } = await fixtures.twoTenants();
    const status = check("invoices_status_check");
    const invoice = await fixtures.invoice(a, { issued: true });
    await expectRejected(update("invoices", invoice.id, "status = 'VOID'"), status);
    await expectRejected(update("invoices", invoice.id, "status = 'VOID', voided_at = now()"), status);

    const paid = await fixtures.invoice(a, { issued: true });
    await fixtures.payment(a, paid.id, 40);
    await expectRejected(update("invoices", paid.id, "status = 'VOID', voided_at = now(), void_reason = 'mistake'"), status);

    await expect(update("invoices", invoice.id, "status = 'VOID', voided_at = now(), void_reason = 'mistake'")).resolves.toBeDefined();
  });
});

describe("an issued invoice does not change (NX007)", () => {
  it("none of its contents can be edited", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });
    const other = await fixtures.client(a);
    const before = await row("invoices", invoice.id);

    const edits = [
      "subtotal = 50, total = 50",
      "discount = 10, total = 90",
      "tax_rate = 18, tax_amount = 18, total = 118",
      "notes = 'changed'",
      "number = 'INV-2026-999999'",
      "issue_date = '2026-11-01'",
      "due_date = '2027-01-31'",
      "currency = 'EUR'",
      "client_name = 'Someone Else'",
      "client_address = 'Elsewhere'",
      "issued_at = now() - interval '1 year'",
      "status = 'DRAFT', number = NULL, issued_at = NULL",
    ];
    for (const set of edits) await expectRejected(update("invoices", invoice.id, set), ISSUED_IMMUTABLE);
    await expectRejected(update("invoices", invoice.id, "client_id = $2", [other.id]), ISSUED_IMMUTABLE);
    await expectRejected(pool.query(`DELETE FROM invoices WHERE id = $1`, [invoice.id]), ISSUED_IMMUTABLE);

    expect(await row("invoices", invoice.id)).toEqual(before);
  });

  it("its lines cannot be added to, edited or removed", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });

    await expectRejected(update("invoice_items", invoice.itemId, "unit_price = 1, line_total = 1"), ISSUED_IMMUTABLE);
    await expectRejected(update("invoice_items", invoice.itemId, "description = 'Something else'"), ISSUED_IMMUTABLE);
    await expectRejected(pool.query(`DELETE FROM invoice_items WHERE id = $1`, [invoice.itemId]), ISSUED_IMMUTABLE);
    await expectRejected(
      pool.query(
        `INSERT INTO invoice_items (id, organization_id, invoice_id, position, description, quantity, unit_price, line_total) VALUES ($1, $2, $3, 2, 'Extra', 1, 5, 5)`,
        [randomUUID(), a.id, invoice.id],
      ),
      ISSUED_IMMUTABLE,
    );
    expect((await pool.query(`SELECT description, line_total FROM invoice_items WHERE invoice_id = $1`, [invoice.id])).rows).toEqual([
      { description: "Work", line_total: "100.00" },
    ]);
  });

  it("a line cannot be moved to another invoice, and a void invoice cannot change at all", async () => {
    const { a } = await fixtures.twoTenants();
    const [draft, other] = await Promise.all([fixtures.invoice(a), fixtures.invoice(a)]);
    await expectRejected(update("invoice_items", draft.itemId, "invoice_id = $2, position = 2", [other.id]), ISSUED_IMMUTABLE);

    const invoice = await fixtures.invoice(a, { issued: true });
    await update("invoices", invoice.id, "status = 'VOID', voided_at = now(), void_reason = 'mistake'");
    await expectRejected(update("invoices", invoice.id, "status = 'ISSUED', voided_at = NULL, void_reason = NULL"), ISSUED_IMMUTABLE);
    await expectRejected(update("invoices", invoice.id, "void_reason = 'rewritten'"), ISSUED_IMMUTABLE);
  });

  it("a draft can still be edited and deleted freely", async () => {
    const { a } = await fixtures.twoTenants();
    const draft = await fixtures.invoice(a);
    await expect(update("invoices", draft.id, "notes = 'edited'")).resolves.toBeDefined();
    await fixtures.transaction(async (client) => {
      await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [draft.id]);
      await client.query(`DELETE FROM invoices WHERE id = $1`, [draft.id]);
    });
    expect(await row("invoices", draft.id)).toBeUndefined();
  });

  it("invoice numbers are unique within an organization, and free across organizations", async () => {
    const { a, b } = await fixtures.twoTenants();
    const first = await fixtures.invoice(a, { issued: true });
    const second = await fixtures.invoice(a);
    const issue = (id: string) =>
      update("invoices", id, "status = 'ISSUED', number = $2, issued_at = now(), issue_date = '2026-12-01', due_date = '2026-12-31', client_name = 'C'", [first.number]);

    await expectRejected(issue(second.id), { code: SqlState.uniqueViolation, constraint: "invoices_organization_id_number_key" });
    await expect(issue((await fixtures.invoice(b)).id)).resolves.toBeDefined();
  });
});

describe("an invoice agrees with its lines and its payments at COMMIT (NX009)", () => {
  it("a subtotal that its lines do not add up to is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const draft = await fixtures.invoice(a);

    // Internally consistent figures (so the CHECK passes), but not what the lines say.
    await expectRejected(update("invoices", draft.id, "subtotal = 5000, total = 5000"), INCONSISTENT);
    // A line changed without the invoice following.
    await expectRejected(update("invoice_items", draft.itemId, "unit_price = 1, line_total = 1"), INCONSISTENT);
    await expectRejected(pool.query(`DELETE FROM invoice_items WHERE id = $1`, [draft.itemId]), INCONSISTENT);
    expect(await row("invoices", draft.id)).toMatchObject({ subtotal: "100.00", total: "100.00" });

    // Both changed together, in one transaction: fine.
    await fixtures.transaction(async (client) => {
      await client.query(`UPDATE invoice_items SET unit_price = 60, line_total = 60 WHERE id = $1`, [draft.itemId]);
      await client.query(`UPDATE invoices SET subtotal = 60, total = 60 WHERE id = $1`, [draft.id]);
    });
    expect(await row("invoices", draft.id)).toMatchObject({ subtotal: "60.00", total: "60.00" });
  });

  it("a payment the invoice does not reflect, and an amount paid no payment explains, are both refused", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });

    await expectRejected(insertPayment(pool, a, invoice.id, 40), INCONSISTENT);
    await expectRejected(update("invoices", invoice.id, "amount_paid = 40, status = 'PARTIALLY_PAID'"), INCONSISTENT);
    expect((await pool.query(`SELECT 1 FROM payments WHERE invoice_id = $1`, [invoice.id])).rowCount).toBe(0);

    await fixtures.payment(a, invoice.id, 40);
    expect(await row("invoices", invoice.id)).toMatchObject({ amount_paid: "40.00", status: "PARTIALLY_PAID" });
  });

  it("an invoice cannot be overpaid, in one payment or in several", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });

    await expectRejected(fixtures.payment(a, invoice.id, 100.01), check("invoices_amounts_check"));
    await fixtures.payment(a, invoice.id, 60);
    await expectRejected(fixtures.payment(a, invoice.id, 40.01), check("invoices_amounts_check"));
    await fixtures.payment(a, invoice.id, 40);

    expect(await row("invoices", invoice.id)).toMatchObject({ amount_paid: "100.00", status: "PAID" });
    await expectRejected(fixtures.payment(a, invoice.id, 0.01), { code: SqlState.checkViolation });
    const { rows } = await pool.query(`SELECT sum(amount)::text AS paid FROM payments WHERE invoice_id = $1`, [invoice.id]);
    expect(rows[0].paid).toBe("100.00");
  });

  it("payments are positive, and cannot be recorded against a draft or a void invoice", async () => {
    const { a } = await fixtures.twoTenants();
    const issued = await fixtures.invoice(a, { issued: true });
    await expectRejected(insertPayment(pool, a, issued.id, 0), check("payments_values_check"));
    await expectRejected(insertPayment(pool, a, issued.id, -5), check("payments_values_check"));

    const draft = await fixtures.invoice(a);
    await expectRejected(fixtures.payment(a, draft.id, 10), { code: SqlState.checkViolation });
    await update("invoices", issued.id, "status = 'VOID', voided_at = now(), void_reason = 'mistake'");
    await expectRejected(fixtures.payment(a, issued.id, 10), ISSUED_IMMUTABLE);
  });

  it("two payments recorded at the same moment cannot together exceed the balance", async () => {
    for (let round = 0; round < 6; round++) {
      const { a } = await fixtures.twoTenants();
      const invoice = await fixtures.invoice(a, { issued: true });

      // Each would be fine alone: 70 + 70 > 100.
      const results = await Promise.allSettled([fixtures.payment(a, invoice.id, 70), fixtures.payment(a, invoice.id, 70)]);

      expect(results.filter((result) => result.status === "fulfilled"), `round ${round}`).toHaveLength(1);
      const state = await row("invoices", invoice.id);
      const { rows } = await pool.query(`SELECT COALESCE(sum(amount), 0)::text AS paid FROM payments WHERE invoice_id = $1 AND reversed_at IS NULL`, [invoice.id]);
      expect([state.amount_paid, rows[0].paid, state.status], `round ${round}`).toEqual(["70.00", "70.00", "PARTIALLY_PAID"]);
    }
  });

  it("a payment inserted while another transaction holds the invoice waits, then is judged against the result", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });
    const first = await pool.connect();
    try {
      await first.query("BEGIN");
      await insertPayment(first, a, invoice.id, 80);
      await first.query(`UPDATE invoices SET amount_paid = 80, status = 'PARTIALLY_PAID' WHERE id = $1`, [invoice.id]);

      // A second payment of 80, with its own matching update, cannot see the first yet.
      const second = fixtures.payment(a, invoice.id, 80).then(() => "committed", (error: pg.DatabaseError) => error.code ?? "error");
      await expect.poll(lockWaiters, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await first.query("COMMIT");

      // Having waited, it would bring the total paid to 160.
      expect(await second).toBe(SqlState.checkViolation);
    } finally {
      await first.query("ROLLBACK").catch(() => undefined);
      first.release();
    }
    expect(await row("invoices", invoice.id)).toMatchObject({ amount_paid: "80.00", status: "PARTIALLY_PAID" });
  });

  it("voiding while a payment is being recorded: whichever commits second is refused", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });
    const paying = await pool.connect();
    try {
      await paying.query("BEGIN");
      await insertPayment(paying, a, invoice.id, 30);
      await paying.query(`UPDATE invoices SET amount_paid = 30, status = 'PARTIALLY_PAID' WHERE id = $1`, [invoice.id]);

      const voiding = update("invoices", invoice.id, "status = 'VOID', voided_at = now(), void_reason = 'mistake'").then(
        () => "committed",
        (error: pg.DatabaseError) => error.code ?? "error",
      );
      await expect.poll(lockWaiters, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      await paying.query("COMMIT");

      // It now sees an invoice with 30 paid, which cannot be void.
      expect(await voiding).toBe(SqlState.checkViolation);
    } finally {
      await paying.query("ROLLBACK").catch(() => undefined);
      paying.release();
    }
    expect(await row("invoices", invoice.id)).toMatchObject({ status: "PARTIALLY_PAID", amount_paid: "30.00" });
  });
});

describe("a payment is history (NX008)", () => {
  it("cannot be edited or deleted", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });
    const payment = await fixtures.payment(a, invoice.id, 40);
    const before = await row("payments", payment.id);

    for (const set of ["amount = 1", "paid_on = '2020-01-01'", "method = 'CARD'", "reference = 'X'", "notes = 'X'", "created_at = now()"]) {
      await expectRejected(update("payments", payment.id, set), PAYMENT_IMMUTABLE);
    }
    await expectRejected(update("payments", payment.id, "recorded_by_member_id = $2", [(await fixtures.member(a.id)).id]), PAYMENT_IMMUTABLE);
    await expectRejected(pool.query(`DELETE FROM payments WHERE id = $1`, [payment.id]), PAYMENT_IMMUTABLE);
    await expectRejected(pool.query(`TRUNCATE payments`), { code: SqlState.appendOnlyViolation });
    expect(await row("payments", payment.id)).toEqual(before);
  });

  it("can be reversed once, whole, with the invoice moved back in the same transaction", async () => {
    const { a } = await fixtures.twoTenants();
    const invoice = await fixtures.invoice(a, { issued: true });
    const payment = await fixtures.payment(a, invoice.id, 40);
    const reverse = `reversed_at = now(), reversed_by_member_id = $2, reversal_reason = 'Entered twice'`;

    // Half a reversal, and a reversal the invoice does not reflect.
    await expectRejected(update("payments", payment.id, "reversed_at = now()"), check("payments_reversal_check"));
    await expectRejected(update("payments", payment.id, reverse, [a.owner.id]), INCONSISTENT);

    await fixtures.transaction(async (client) => {
      await client.query(`UPDATE payments SET ${reverse} WHERE id = $1`, [payment.id, a.owner.id]);
      await client.query(`UPDATE invoices SET amount_paid = 0, status = 'ISSUED' WHERE id = $1`, [invoice.id]);
    });
    expect(await row("invoices", invoice.id)).toMatchObject({ amount_paid: "0.00", status: "ISSUED" });

    // A reversal is final.
    await expectRejected(update("payments", payment.id, "reversed_at = NULL, reversed_by_member_id = NULL, reversal_reason = NULL"), PAYMENT_IMMUTABLE);
    await expectRejected(update("payments", payment.id, "reversal_reason = 'Rewritten'"), PAYMENT_IMMUTABLE);
  });
});

describe("expenses", () => {
  const approve = `status = 'APPROVED', submitted_at = now(), reviewed_at = now(), reviewer_member_id = $2`;

  it("nobody reviews their own expense", async () => {
    const { a } = await fixtures.twoTenants();
    const submitter = await fixtures.member(a.id, "MANAGER");
    const expense = await fixtures.expense(a, submitter.id);

    await expectRejected(update("expenses", expense.id, approve, [submitter.id]), check("expenses_no_self_review_check"));
    await expectRejected(
      update("expenses", expense.id, `status = 'REJECTED', submitted_at = now(), reviewed_at = now(), rejection_reason = 'No', reviewer_member_id = $2`, [submitter.id]),
      check("expenses_no_self_review_check"),
    );
    // The owner's own expense, approved by the owner.
    const own = await fixtures.expense(a);
    await expectRejected(update("expenses", own.id, approve, [a.owner.id]), check("expenses_no_self_review_check"));
    await expect(update("expenses", expense.id, approve, [a.owner.id])).resolves.toBeDefined();
  });

  it("the status agrees with what has happened", async () => {
    const { a } = await fixtures.twoTenants();
    const reviewer = await fixtures.member(a.id, "ADMIN");
    const status = check("expenses_status_check");
    const fresh = async () => (await fixtures.expense(a)).id;

    await expectRejected(update("expenses", await fresh(), "status = 'SUBMITTED'"), status); // no submission time
    await expectRejected(update("expenses", await fresh(), "status = 'APPROVED', submitted_at = now()"), status); // no reviewer
    await expectRejected(update("expenses", await fresh(), `status = 'REJECTED', submitted_at = now(), reviewed_at = now(), reviewer_member_id = $2`, [reviewer.id]), status); // no reason
    await expectRejected(
      update("expenses", await fresh(), `status = 'REJECTED', submitted_at = now(), reviewed_at = now(), rejection_reason = '  ', reviewer_member_id = $2`, [reviewer.id]),
      status,
    );
    await expectRejected(update("expenses", await fresh(), `status = 'PAID', submitted_at = now(), paid_at = now(), paid_by_member_id = $2`, [reviewer.id]), status); // never approved
    await expectRejected(update("expenses", await fresh(), `${approve}, paid_at = now()`, [reviewer.id]), status); // approved, yet a payment time
    await expectRejected(update("expenses", await fresh(), "rejection_reason = 'x'"), status); // a draft with a rejection
  });

  it("amounts are positive and the currency is a code", async () => {
    const { a } = await fixtures.twoTenants();
    const expense = await fixtures.expense(a);
    const values = check("expenses_values_check");
    for (const set of ["amount = 0", "amount = -1", "currency = 'usd'", "title = ' '"]) await expectRejected(update("expenses", expense.id, set), values);
  });

  it("a paid expense cannot change; only a draft can be deleted; an expense cannot change hands (NX010)", async () => {
    const { a } = await fixtures.twoTenants();
    const reviewer = await fixtures.member(a.id, "ADMIN");
    const expense = await fixtures.expense(a);
    await expectRejected(update("expenses", expense.id, "submitted_by_member_id = $2", [reviewer.id]), EXPENSE_IMMUTABLE);

    await update("expenses", expense.id, approve, [reviewer.id]);
    await expectRejected(pool.query(`DELETE FROM expenses WHERE id = $1`, [expense.id]), EXPENSE_IMMUTABLE);
    await update("expenses", expense.id, "status = 'PAID', paid_at = now(), paid_by_member_id = $2", [a.owner.id]);

    for (const set of ["amount = 1", "title = 'Changed'", "status = 'APPROVED', paid_at = NULL, paid_by_member_id = NULL", "paid_at = now()"]) {
      await expectRejected(update("expenses", expense.id, set), EXPENSE_IMMUTABLE);
    }
    await expectRejected(pool.query(`DELETE FROM expenses WHERE id = $1`, [expense.id]), EXPENSE_IMMUTABLE);
    const draft = await fixtures.expense(a);
    await expect(pool.query(`DELETE FROM expenses WHERE id = $1`, [draft.id])).resolves.toBeDefined();
  });

  it("what an expense claims cannot change once it is submitted: what is approved is what was filed (NX010)", async () => {
    const { a } = await fixtures.twoTenants();
    const reviewer = await fixtures.member(a.id, "ADMIN");
    const other = await fixtures.expenseCategory(a.id, { name: "Another category" });
    // Each of these changes the value it names, whatever it was before.
    const contents = [
      "amount = amount + 1000",
      "currency = CASE currency WHEN 'EUR' THEN 'GBP' ELSE 'EUR' END",
      "title = title || ' (edited)'",
      "description = coalesce(description, '') || ' more'",
      "vendor = coalesce(vendor, '') || ' Ltd'",
      "receipt_reference = coalesce(receipt_reference, '') || '-2'",
      "expense_date = expense_date - 1",
    ];

    // A draft is freely editable, category included.
    const expense = await fixtures.expense(a);
    for (const set of contents) await expect(update("expenses", expense.id, set), set).resolves.toBeDefined();
    contents.push(`category_id = '${other.id}'`);

    // Submitted, then approved: every one of those is refused, alone or smuggled in with the approval itself.
    await update("expenses", expense.id, "status = 'SUBMITTED', submitted_at = now()");
    for (const set of contents) await expectRejected(update("expenses", expense.id, set), EXPENSE_IMMUTABLE);
    await expectRejected(update("expenses", expense.id, `${approve}, amount = amount + 1000`, [reviewer.id]), EXPENSE_IMMUTABLE);
    await update("expenses", expense.id, approve, [reviewer.id]);
    for (const set of contents) await expectRejected(update("expenses", expense.id, set), EXPENSE_IMMUTABLE);

    // Rejected is no different, until it is reopened as a draft.
    const rejected = await fixtures.expense(a);
    await update(
      "expenses",
      rejected.id,
      "status = 'REJECTED', submitted_at = now(), reviewed_at = now(), rejection_reason = 'No receipt', reviewer_member_id = $2",
      [reviewer.id],
    );
    await expectRejected(update("expenses", rejected.id, "amount = 1"), EXPENSE_IMMUTABLE);
    const reopen = "status = 'DRAFT', submitted_at = NULL, reviewed_at = NULL, rejection_reason = NULL, reviewer_member_id = NULL";
    await expectRejected(update("expenses", rejected.id, `${reopen}, amount = 1`), EXPENSE_IMMUTABLE);
    await update("expenses", rejected.id, reopen);
    await expect(update("expenses", rejected.id, "amount = 1")).resolves.toBeDefined();
  });
});

describe("nothing is orphaned by a delete", () => {
  it("clients with invoices, invoices with lines, categories with expenses and members with records cannot be deleted", async () => {
    const { a } = await fixtures.twoTenants();
    const recorder = await fixtures.member(a.id, "ADMIN");
    const invoice = await fixtures.invoice(a);
    const expense = await fixtures.expense(a, recorder.id);

    await expectRejected(pool.query(`DELETE FROM clients WHERE id = $1`, [invoice.clientId]), fk("invoices_organization_id_client_id_fkey"));
    await expectRejected(pool.query(`DELETE FROM invoices WHERE id = $1`, [invoice.id]), fk("invoice_items_organization_id_invoice_id_fkey"));
    await expectRejected(pool.query(`DELETE FROM expense_categories WHERE id = $1`, [expense.categoryId]), fk("expenses_organization_id_category_id_fkey"));
    await expectRejected(pool.query(`DELETE FROM organization_members WHERE id = $1`, [recorder.id]), fk("expenses_organization_id_submitted_by_member_id_fkey"));
    await expectRejected(pool.query(`DELETE FROM organizations WHERE id = $1`, [a.id]), { code: SqlState.foreignKeyViolation });
  });
});

describe("after every test in this file", () => {
  it("every invoice agrees with its lines and payments, and no expense was reviewed by its submitter", async () => {
    const invoices = await pool.query(
      `SELECT i.id FROM invoices i
        WHERE i.subtotal <> (SELECT COALESCE(sum(t.line_total), 0) FROM invoice_items t WHERE t.invoice_id = i.id)
           OR i.amount_paid <> (SELECT COALESCE(sum(p.amount), 0) FROM payments p WHERE p.invoice_id = i.id AND p.reversed_at IS NULL)
           OR i.amount_paid > i.total`,
    );
    const expenses = await pool.query(`SELECT id FROM expenses WHERE reviewer_member_id = submitted_by_member_id`);
    const crossed = await pool.query(
      `SELECT p.id FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.organization_id <> p.organization_id OR i.currency <> p.currency`,
    );
    expect([invoices.rows, expenses.rows, crossed.rows]).toEqual([[], [], []]);
  });
});
