import { z } from "zod";

import { EXPENSE_STATUSES, PAYMENT_METHODS } from "@/server/rbac/finance";

import { date, optionalDate } from "../projects/schemas";

/**
 * Validation for the finance forms. Messages are shown next to the field.
 *
 * These schemas shape what people typed into something the services accept,
 * and explain mistakes early. They are not the authority: every service
 * validates again, exactly, against the currency of the record (a schema here
 * does not know whether the currency has decimals). Amounts stay strings all
 * the way: nothing in this file turns one into a JavaScript number.
 *
 * No schema has a field for a subtotal, a line total, a tax amount, a total,
 * a currency, a status, a submitter or a reviewer. Those are never read from
 * a request.
 */

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const noControl = (value: string) => !CONTROL.test(value);

const requiredLine = (max: number, missing: string) =>
  z
    .string(missing)
    .trim()
    .min(1, missing)
    .max(max, `Use at most ${max} characters.`)
    .refine(noControl, "Remove the control characters.");

const optionalLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .refine(noControl, "Remove the control characters.")
    .transform((value) => (value === "" ? null : value));

const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;
const AMOUNT_MESSAGE = "Enter a plain number, such as 1250 or 1250.50. No currency symbols or separators.";
const isZero = (value: string) => /^0+(\.0+)?$/.test(value);

/** Zero or more. */
const amount = z.string("Enter an amount.").trim().regex(AMOUNT, AMOUNT_MESSAGE);
/** More than zero. */
const positiveAmount = amount.refine((value) => !isZero(value), "Enter an amount greater than zero.");
/** Empty means none. */
const optionalAmount = z
  .string()
  .trim()
  .refine((value) => value === "" || AMOUNT.test(value), AMOUNT_MESSAGE)
  .transform((value) => (value === "" ? null : value));

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[0-9+()\-.\s]{3,40}$/;

export const clientSchema = z.object({
  name: requiredLine(120, "Enter a name."),
  companyName: optionalLine(160),
  email: optionalLine(254).refine((value) => value === null || EMAIL.test(value), "Enter a valid email address, or leave it empty."),
  phone: optionalLine(40).refine(
    (value) => value === null || PHONE.test(value),
    "Use digits, spaces and + ( ) - . only, or leave it empty.",
  ),
  billingAddress: optionalLine(1000),
  notes: optionalLine(2000),
});

const RATE = /^\d{1,3}(\.\d{1,3})?$/;
/** A percentage from 0 to 100 with at most three decimals, compared as text and integers only. */
const rateInRange = (value: string) => {
  if (!RATE.test(value)) return false;
  const [whole = "0", fraction = ""] = value.split(".");
  const thousandths = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0"));
  return thousandths <= 100_000n;
};

export const MAX_FORM_LINES = 100;

export const invoiceItemSchema = z.object({
  description: requiredLine(500, "Describe each line."),
  quantity: z
    .string("Enter a quantity for each line.")
    .trim()
    .regex(/^\d{1,9}(\.\d{1,3})?$/, "Quantities are plain numbers with at most three decimals.")
    .refine((value) => !isZero(value), "Each quantity must be greater than zero."),
  unitPrice: z.string("Enter a unit price for each line.").trim().regex(AMOUNT, `Unit price: ${AMOUNT_MESSAGE}`),
});

export const invoiceSchema = z
  .object({
    clientId: z.uuid("Choose a client."),
    issueDate: optionalDate,
    dueDate: optionalDate,
    discount: optionalAmount,
    taxRate: z
      .string()
      .trim()
      .refine((value) => value === "" || rateInRange(value), "Enter a percentage from 0 to 100, with at most three decimals.")
      .transform((value) => (value === "" ? null : value)),
    notes: optionalLine(2000),
    items: z.array(invoiceItemSchema).max(MAX_FORM_LINES, `An invoice can have at most ${MAX_FORM_LINES} lines.`),
  })
  .refine((value) => value.issueDate === null || value.dueDate === null || value.dueDate >= value.issueDate, {
    path: ["dueDate"],
    message: "The due date cannot be before the issue date.",
  });

export const paymentSchema = z.object({
  amount: positiveAmount,
  paidOn: date,
  method: z.enum(PAYMENT_METHODS, "Choose how it was paid."),
  reference: optionalLine(120),
  notes: optionalLine(1000),
});

/** Why an invoice is voided, a payment reversed or an expense rejected. Always required. */
export const reasonSchema = requiredLine(500, "Give a reason.");

export const expenseSchema = z.object({
  title: requiredLine(160, "Enter a title."),
  description: optionalLine(2000),
  vendor: optionalLine(160),
  receiptReference: optionalLine(120),
  amount: positiveAmount,
  categoryId: z.uuid("Choose a category."),
  expenseDate: date,
});

export const categorySchema = z.object({ name: requiredLine(80, "Enter a name.") });

export const expenseStatusSchema = z.enum(EXPENSE_STATUSES);
