/**
 * Money arithmetic for NEXUS. Pure: no database, no framework, usable in the
 * browser for previews and on the server for the figures that are stored.
 *
 * The strategy, in full:
 *
 * - An amount is an integer number of MINOR UNITS (cents for USD, whole yen
 *   for JPY), held in a `bigint`. Every calculation is integer arithmetic.
 *   JavaScript `number` is never used for money: 0.1 + 0.2 is not 0.3.
 *
 * - A currency is an ISO 4217 code from the list below, each with its number
 *   of minor-unit digits (its "exponent"): 2 for most, 0 for JPY, RWF, UGX.
 *   An amount typed with more decimals than its currency has is rejected,
 *   never rounded: "10.005 USD" is an error, and so is "10.5 JPY".
 *
 * - The database stores amounts as NUMERIC(16,2), which holds every supported
 *   currency exactly. Three-decimal currencies (BHD, KWD, ...) are not
 *   supported, and are refused rather than truncated.
 *
 * - Rounding happens in exactly two places, both "half up", both documented
 *   where they occur: a line total (quantity can have three decimals), and a
 *   tax amount (a rate applied to the taxable amount). Everything else is
 *   addition and subtraction of integers.
 *
 * - Currencies are never mixed and never converted. There are no exchange
 *   rates anywhere in the application.
 */

/** Minor-unit digits per supported ISO 4217 currency code. */
export const CURRENCY_EXPONENTS: Readonly<Record<string, 0 | 2>> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  RWF: 0,
  KES: 2,
  UGX: 0,
  TZS: 2,
  NGN: 2,
  GHS: 2,
  ZAR: 2,
  CAD: 2,
  AUD: 2,
  CHF: 2,
  JPY: 0,
  CNY: 2,
  INR: 2,
  AED: 2,
  BRL: 2,
};

export const isSupportedCurrency = (code: unknown): code is string =>
  typeof code === "string" && Object.hasOwn(CURRENCY_EXPONENTS, code);

/** The currency's exponent. Throws for an unsupported code: callers validate first. */
export function exponentOf(currency: string): 0 | 2 {
  const exponent = CURRENCY_EXPONENTS[currency];
  if (exponent === undefined || !Object.hasOwn(CURRENCY_EXPONENTS, currency)) {
    throw new RangeError(`Unsupported currency: ${String(currency).slice(0, 8)}`);
  }
  return exponent;
}

/**
 * The largest amount accepted anywhere, in major units: 9,999,999,999.99.
 * Far above any real invoice, far below what NUMERIC(16,2) and the sums
 * built from it can hold.
 */
export const MAX_AMOUNT_MAJOR = 9_999_999_999n;

const pow10 = (digits: number): bigint => 10n ** BigInt(digits);

export const maxAmountMinor = (currency: string): bigint =>
  MAX_AMOUNT_MAJOR * pow10(exponentOf(currency)) + (pow10(exponentOf(currency)) - 1n);

/**
 * Parses an amount typed by a person into minor units, or null.
 *
 * Accepts plain decimals only: digits, optionally a point and at most as many
 * decimals as the currency has. No sign, no exponent, no thousands separators,
 * no surrounding text. Zero is accepted here; callers that need a positive
 * amount check that themselves.
 */
export function parseAmount(input: unknown, currency: string): bigint | null {
  if (typeof input !== "string") return null;
  const exponent = exponentOf(currency);
  const text = input.trim();
  const match = /^(\d{1,10})(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const decimals = match[2] ?? "";
  if (decimals.length > exponent) return null;
  const minor = BigInt(match[1]!) * pow10(exponent) + BigInt(decimals.padEnd(exponent, "0") || "0");
  return minor > maxAmountMinor(currency) ? null : minor;
}

/** Minor units as a plain decimal string in major units: 123450n USD -> "1234.50". */
export function formatAmount(minor: bigint, currency: string): string {
  const exponent = exponentOf(currency);
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(exponent + 1, "0");
  const whole = exponent === 0 ? digits : digits.slice(0, -exponent);
  const fraction = exponent === 0 ? "" : `.${digits.slice(-exponent)}`;
  return `${negative ? "-" : ""}${whole}${fraction}`;
}

/**
 * Reads an amount as the database returns it (NUMERIC(16,2), so "1234.50")
 * into minor units of its currency. For a zero-decimal currency the stored
 * decimals must be zero; anything else means the row was not written by this
 * application, and is an error rather than something to round.
 */
export function fromStored(value: { toString(): string } | string, currency: string): bigint {
  const text = value.toString();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new RangeError("Stored amount is not a plain decimal.");
  const exponent = exponentOf(currency);
  const decimals = (match[3] ?? "").padEnd(2, "0");
  if (exponent === 0 && decimals !== "00") throw new RangeError("Stored amount has decimals its currency does not have.");
  const minor = BigInt(match[2]!) * pow10(exponent) + (exponent === 0 ? 0n : BigInt(decimals));
  return match[1] === "-" ? -minor : minor;
}

/** The form in which an amount is handed to the database: a decimal string, never a number. */
export const toStored = formatAmount;

/**
 * An amount for people to read, always with its currency code:
 * "USD 1,234.50", "JPY 1,235". The code is never dropped or replaced by a
 * symbol, because "$" does not say which dollar.
 */
export function displayMoney(minor: bigint, currency: string, locale = "en"): string {
  const exponent = exponentOf(currency);
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(exponent + 1, "0");
  const whole = exponent === 0 ? digits : digits.slice(0, -exponent);
  // Grouping is done on the integer part as a bigint, so no precision is lost.
  const grouped = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(BigInt(whole));
  const point = new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === "decimal")?.value ?? ".";
  const fraction = exponent === 0 ? "" : `${point}${digits.slice(-exponent)}`;
  return `${currency} ${negative ? "-" : ""}${grouped}${fraction}`;
}

// ---------------------------------------------------------------------------
// Quantities and rates
// ---------------------------------------------------------------------------

/** Quantities have up to three decimals (1.5 hours, 0.125 tonnes). Held in thousandths. */
export const QUANTITY_SCALE = 1000n;
export const MAX_QUANTITY_THOUSANDTHS = 999_999_999n * QUANTITY_SCALE;

/** Parses a quantity into thousandths. Must be greater than zero. */
export function parseQuantity(input: unknown): bigint | null {
  if (typeof input !== "string") return null;
  const match = /^(\d{1,9})(?:\.(\d{1,3}))?$/.exec(input.trim());
  if (!match) return null;
  const thousandths = BigInt(match[1]!) * QUANTITY_SCALE + BigInt((match[2] ?? "").padEnd(3, "0") || "0");
  return thousandths <= 0n || thousandths > MAX_QUANTITY_THOUSANDTHS ? null : thousandths;
}

/** Thousandths as a decimal string with no trailing zeros: 1500n -> "1.5". */
export function formatQuantity(thousandths: bigint): string {
  const whole = thousandths / QUANTITY_SCALE;
  const fraction = (thousandths % QUANTITY_SCALE).toString().padStart(3, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/** A stored quantity (NUMERIC(12,3)) in thousandths. */
export function quantityFromStored(value: { toString(): string } | string): bigint {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(value.toString());
  if (!match) throw new RangeError("Stored quantity is not a plain decimal.");
  return BigInt(match[1]!) * QUANTITY_SCALE + BigInt((match[2] ?? "").padEnd(3, "0") || "0");
}

/** Tax rates are percentages with up to three decimals (18, 7.5, 8.875). Held in thousandths of a percent. */
export const MAX_RATE_THOUSANDTHS = 100_000n;

/** Parses a percentage between 0 and 100 into thousandths of a percent. */
export function parseRate(input: unknown): bigint | null {
  if (typeof input !== "string") return null;
  const match = /^(\d{1,3})(?:\.(\d{1,3}))?$/.exec(input.trim());
  if (!match) return null;
  const thousandths = BigInt(match[1]!) * 1000n + BigInt((match[2] ?? "").padEnd(3, "0") || "0");
  return thousandths > MAX_RATE_THOUSANDTHS ? null : thousandths;
}

export function formatRate(thousandths: bigint): string {
  const whole = thousandths / 1000n;
  const fraction = (thousandths % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

export const rateFromStored = (value: { toString(): string } | string): bigint => {
  const rate = parseRate(value.toString());
  if (rate === null) throw new RangeError("Stored rate is not a valid percentage.");
  return rate;
};

// ---------------------------------------------------------------------------
// Invoice calculation
// ---------------------------------------------------------------------------

/** Integer division rounding half up. Both arguments are non-negative here. */
function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/**
 * quantity x unit price, in minor units.
 * ROUNDING POINT 1: a quantity can have three decimals, so the product can
 * fall between minor units. It is rounded half up, per line. The invoice
 * subtotal is the sum of these rounded line totals, so the lines printed on
 * an invoice always add up to its subtotal exactly.
 */
export function lineTotal(quantityThousandths: bigint, unitPriceMinor: bigint): bigint {
  return divideHalfUp(quantityThousandths * unitPriceMinor, QUANTITY_SCALE);
}

/**
 * A tax rate applied to a taxable amount, in minor units.
 * ROUNDING POINT 2: rounded half up, once, on the invoice's whole taxable
 * amount (not per line).
 */
export function taxOn(taxableMinor: bigint, rateThousandths: bigint): bigint {
  return divideHalfUp(taxableMinor * rateThousandths, 100_000n);
}

export interface LineInput {
  quantityThousandths: bigint;
  unitPriceMinor: bigint;
}

export interface InvoiceTotals {
  lineTotals: bigint[];
  subtotal: bigint;
  discount: bigint;
  /** subtotal - discount */
  taxable: bigint;
  tax: bigint;
  total: bigint;
}

export type CalculationProblem = "no_items" | "discount_exceeds_subtotal" | "amount_too_large";

/**
 * Every figure on an invoice, from its lines, a fixed discount amount and an
 * optional tax rate:
 *
 *   subtotal = sum of line totals
 *   taxable  = subtotal - discount          (discount may not exceed subtotal)
 *   tax      = taxable x rate               (zero when there is no rate)
 *   total    = taxable + tax
 *
 * The only inputs are quantities, unit prices, the discount and the rate.
 * Nothing here accepts a total: totals are always computed, never supplied.
 */
export function calculateInvoice(
  lines: readonly LineInput[],
  discountMinor: bigint,
  taxRateThousandths: bigint | null,
  currency: string,
): { ok: true; totals: InvoiceTotals } | { ok: false; problem: CalculationProblem } {
  if (lines.length === 0) return { ok: false, problem: "no_items" };
  const limit = maxAmountMinor(currency);

  const lineTotals = lines.map((line) => lineTotal(line.quantityThousandths, line.unitPriceMinor));
  if (lineTotals.some((amount) => amount > limit)) return { ok: false, problem: "amount_too_large" };
  const subtotal = lineTotals.reduce((sum, amount) => sum + amount, 0n);
  if (discountMinor > subtotal) return { ok: false, problem: "discount_exceeds_subtotal" };

  const taxable = subtotal - discountMinor;
  const tax = taxRateThousandths === null ? 0n : taxOn(taxable, taxRateThousandths);
  const total = taxable + tax;
  if (subtotal > limit || total > limit) return { ok: false, problem: "amount_too_large" };

  return { ok: true, totals: { lineTotals, subtotal, discount: discountMinor, taxable, tax, total } };
}

// ---------------------------------------------------------------------------
// Invoice numbers
// ---------------------------------------------------------------------------

/**
 * "INV-2026-000042": a prefix, the year the invoice was issued, and the
 * organization's running sequence number, zero-padded to six digits (longer
 * when it outgrows them). The sequence is one counter per organization and
 * never restarts, so the year is information, not part of what makes the
 * number unique.
 */
export function formatInvoiceNumber(sequence: number, issueDate: string): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError("Invoice sequence must be a positive integer.");
  const year = /^(\d{4})-\d{2}-\d{2}$/.exec(issueDate)?.[1];
  if (!year) throw new RangeError("Issue date must be YYYY-MM-DD.");
  return `INV-${year}-${String(sequence).padStart(6, "0")}`;
}

/** A stored amount (a decimal from the database) ready to show: "USD 1,234.50". */
export function displayStored(value: { toString(): string } | string, currency: string, locale = "en"): string {
  return displayMoney(fromStored(value, currency), currency, locale);
}
