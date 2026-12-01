import { describe, expect, it } from "vitest";

import { categorySchema, clientSchema, expenseSchema, invoiceSchema, paymentSchema, reasonSchema } from "./schemas";

const ID = "0193a5e2-7c1b-7d4e-9f3a-2b6c8d0e1f42";

const client = { name: "Acme", companyName: "", email: "", phone: "", billingAddress: "", notes: "" };
const invoice = {
  clientId: ID,
  issueDate: "2026-03-01",
  dueDate: "2026-03-31",
  discount: "",
  taxRate: "",
  notes: "",
  items: [{ description: "Design", quantity: "2", unitPrice: "150.00" }],
};
const payment = { amount: "50", paidOn: "2026-03-05", method: "CASH", reference: "", notes: "" };
const expense = { title: "Taxi", description: "", vendor: "", receiptReference: "", amount: "12.50", categoryId: ID, expenseDate: "2026-03-02" };

const errorsOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.success ? [] : result.error!.issues.map((issue) => String(issue.path[0]));

describe("clientSchema", () => {
  it("needs only a name; empty optional fields become null", () => {
    expect(clientSchema.parse({ ...client, name: "  Acme  " })).toEqual({
      name: "Acme",
      companyName: null,
      email: null,
      phone: null,
      billingAddress: null,
      notes: null,
    });
  });

  it("rejects a missing name, a malformed email and a phone with letters", () => {
    expect(errorsOf(clientSchema.safeParse({ ...client, name: "   " }))).toEqual(["name"]);
    expect(errorsOf(clientSchema.safeParse({ ...client, email: "not-an-email" }))).toEqual(["email"]);
    expect(errorsOf(clientSchema.safeParse({ ...client, phone: "call me" }))).toEqual(["phone"]);
    expect(clientSchema.safeParse({ ...client, email: "a@b.test", phone: "+250 (788) 123-456" }).success).toBe(true);
  });

  it("enforces lengths and refuses control characters", () => {
    expect(errorsOf(clientSchema.safeParse({ ...client, name: "x".repeat(121) }))).toEqual(["name"]);
    expect(errorsOf(clientSchema.safeParse({ ...client, notes: "x".repeat(2001) }))).toEqual(["notes"]);
    expect(errorsOf(clientSchema.safeParse({ ...client, name: "Ac\u0000me" }))).toEqual(["name"]);
    // Line breaks are fine in an address.
    expect(clientSchema.parse({ ...client, billingAddress: "1 Main St\nKigali" }).billingAddress).toBe("1 Main St\nKigali");
  });
});

describe("invoiceSchema", () => {
  it("keeps amounts, quantities and rates as strings, and has no field for any total", () => {
    const parsed = invoiceSchema.parse({ ...invoice, discount: "10.50", taxRate: "18", subtotal: "1", total: "1", status: "PAID", currency: "EUR" });
    expect(parsed).toEqual({
      clientId: ID,
      issueDate: "2026-03-01",
      dueDate: "2026-03-31",
      discount: "10.50",
      taxRate: "18",
      notes: null,
      items: [{ description: "Design", quantity: "2", unitPrice: "150.00" }],
    });
    expect(parsed).not.toHaveProperty("total");
    expect(parsed).not.toHaveProperty("subtotal");
    expect(parsed).not.toHaveProperty("status");
    expect(parsed).not.toHaveProperty("currency");
    expect(parsed.items[0]).not.toHaveProperty("lineTotal");
  });

  it("allows a draft with no lines and no dates", () => {
    expect(invoiceSchema.parse({ ...invoice, issueDate: "", dueDate: "", items: [] })).toMatchObject({ issueDate: null, dueDate: null, items: [] });
  });

  it.each(["-1", "1e3", "1,000", "$5", "0x10", "1.234", " ", "12345678901", "NaN", "Infinity"])("rejects the unit price %j", (unitPrice) => {
    expect(errorsOf(invoiceSchema.safeParse({ ...invoice, items: [{ description: "x", quantity: "1", unitPrice }] }))).toEqual(["items"]);
  });

  it.each(["0", "0.000", "-2", "1.2345", "abc", ""])("rejects the quantity %j", (quantity) => {
    expect(errorsOf(invoiceSchema.safeParse({ ...invoice, items: [{ description: "x", quantity, unitPrice: "1" }] }))).toEqual(["items"]);
  });

  it("requires a description on every line and caps the number of lines", () => {
    expect(errorsOf(invoiceSchema.safeParse({ ...invoice, items: [{ description: " ", quantity: "1", unitPrice: "1" }] }))).toEqual(["items"]);
    const line = { description: "x", quantity: "1", unitPrice: "1" };
    expect(invoiceSchema.safeParse({ ...invoice, items: Array.from({ length: 100 }, () => line) }).success).toBe(true);
    expect(errorsOf(invoiceSchema.safeParse({ ...invoice, items: Array.from({ length: 101 }, () => line) }))).toEqual(["items"]);
  });

  it("accepts tax rates from 0 to 100 with up to three decimals, and nothing else", () => {
    for (const taxRate of ["0", "7.5", "18", "99.999", "100", "100.000"]) {
      expect(invoiceSchema.safeParse({ ...invoice, taxRate }).success, taxRate).toBe(true);
    }
    for (const taxRate of ["100.001", "101", "-1", "18%", "7.5555", "1e1"]) {
      expect(errorsOf(invoiceSchema.safeParse({ ...invoice, taxRate })), taxRate).toEqual(["taxRate"]);
    }
  });

  it("rejects a due date before the issue date, a date that does not exist, and a client that is not an id", () => {
    expect(errorsOf(invoiceSchema.safeParse({ ...invoice, dueDate: "2026-02-28" }))).toEqual(["dueDate"]);
    expect(errorsOf(invoiceSchema.safeParse({ ...invoice, issueDate: "2026-02-30" }))).toEqual(["issueDate"]);
    expect(errorsOf(invoiceSchema.safeParse({ ...invoice, clientId: "" }))).toEqual(["clientId"]);
    expect(invoiceSchema.safeParse({ ...invoice, dueDate: invoice.issueDate }).success).toBe(true);
  });

  it("rejects a negative or malformed discount", () => {
    for (const discount of ["-5", "5%", "1.999"]) {
      expect(errorsOf(invoiceSchema.safeParse({ ...invoice, discount })), discount).toEqual(["discount"]);
    }
  });
});

describe("paymentSchema", () => {
  it("accepts a positive amount with a known method", () => {
    expect(paymentSchema.parse(payment)).toEqual({ amount: "50", paidOn: "2026-03-05", method: "CASH", reference: null, notes: null });
  });

  it.each(["0", "0.00", "-10", "", "ten", "1e2", "99999999999"])("rejects the amount %j", (amount) => {
    expect(errorsOf(paymentSchema.safeParse({ ...payment, amount }))).toEqual(["amount"]);
  });

  it("rejects an unknown method and a missing date, and ignores a currency or invoice status sent along", () => {
    expect(errorsOf(paymentSchema.safeParse({ ...payment, method: "BITCOIN" }))).toEqual(["method"]);
    expect(errorsOf(paymentSchema.safeParse({ ...payment, paidOn: "" }))).toEqual(["paidOn"]);
    expect(paymentSchema.parse({ ...payment, currency: "EUR", status: "PAID" })).not.toHaveProperty("currency");
  });
});

describe("expenseSchema", () => {
  it("accepts a complete expense and drops fields it does not define", () => {
    const parsed = expenseSchema.parse({ ...expense, status: "APPROVED", submittedByMemberId: ID, reviewerMemberId: ID, currency: "EUR" });
    expect(parsed).toEqual({
      title: "Taxi",
      description: null,
      vendor: null,
      receiptReference: null,
      amount: "12.50",
      categoryId: ID,
      expenseDate: "2026-03-02",
    });
  });

  it("requires a title, a positive amount, a category and a real date", () => {
    expect(errorsOf(expenseSchema.safeParse({ ...expense, title: "" }))).toEqual(["title"]);
    expect(errorsOf(expenseSchema.safeParse({ ...expense, amount: "0" }))).toEqual(["amount"]);
    expect(errorsOf(expenseSchema.safeParse({ ...expense, amount: "-3" }))).toEqual(["amount"]);
    expect(errorsOf(expenseSchema.safeParse({ ...expense, categoryId: "travel" }))).toEqual(["categoryId"]);
    expect(errorsOf(expenseSchema.safeParse({ ...expense, expenseDate: "2026-13-01" }))).toEqual(["expenseDate"]);
  });
});

describe("reasons and category names", () => {
  it("a reason is required, trimmed and bounded", () => {
    expect(reasonSchema.parse("  Wrong amount  ")).toBe("Wrong amount");
    expect(reasonSchema.safeParse("   ").success).toBe(false);
    expect(reasonSchema.safeParse("x".repeat(501)).success).toBe(false);
  });

  it("a category needs a name of at most 80 characters", () => {
    expect(categorySchema.parse({ name: " Travel " })).toEqual({ name: "Travel" });
    expect(categorySchema.safeParse({ name: "" }).success).toBe(false);
    expect(categorySchema.safeParse({ name: "x".repeat(81) }).success).toBe(false);
  });
});
