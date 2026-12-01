import "server-only";

import { invalid } from "@/server/errors";
import type { Tx } from "@/server/organizations/transaction";

import { fromStored, isSupportedCurrency, toStored } from "./money";

/** Helpers shared by the finance services. */

export const FINANCE_PAGE_SIZE = 25;

/** An amount as services return it: an exact decimal string and its currency. Never a number. */
export interface Money {
  amount: string;
  currency: string;
}

type Stored = { toFixed(decimals: number): string };

/** A stored decimal as minor units. `toFixed(2)` avoids exponent notation for any magnitude. */
export const minor = (value: Stored, currency: string): bigint => fromStored(value.toFixed(2), currency);

export const money = (minorUnits: bigint, currency: string): Money => ({ amount: toStored(minorUnits, currency), currency });

export const storedMoney = (value: Stored, currency: string): Money => money(minor(value, currency), currency);

/**
 * The organization's currency, read inside the transaction. New invoices and
 * expenses are created in it. It must be one the money module knows how to
 * handle exactly; anything else is refused rather than guessed at.
 */
export async function organizationCurrency(tx: Tx, organizationId: string): Promise<string> {
  const organization = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { currency: true } });
  if (!isSupportedCurrency(organization.currency)) throw invalid("invalid_input");
  return organization.currency;
}

/** Collapses whitespace in a single-line value; null for empty. Undefined when invalid. */
export function line(value: unknown, max: number, required: true): string | undefined;
export function line(value: unknown, max: number, required?: false): string | null | undefined;
export function line(value: unknown, max: number, required = false): string | null | undefined {
  if (value === null || value === undefined) return required ? undefined : null;
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value.replace(/[\t\n\r]/g, " "))) return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length === 0) return required ? undefined : null;
  return text.length > max ? undefined : text;
}

/** Multi-line text: trimmed, bounded, line breaks kept; null for empty. Undefined when invalid. */
export function paragraph(value: unknown, max: number): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return undefined;
  const text = value.replace(/\r\n/g, "\n").trim();
  if (text.length === 0) return null;
  return text.length > max ? undefined : text;
}

/** Throws invalid-input for an undefined (rejected) value; otherwise returns it. */
export function must<T>(value: T | undefined): T {
  if (value === undefined) throw invalid("invalid_input");
  return value;
}

/** A 1-based page number from untrusted input, clamped to the pages that exist. */
export function pageOf(requested: unknown, total: number): { page: number; pageCount: number; skip: number } {
  const pageCount = Math.max(1, Math.ceil(total / FINANCE_PAGE_SIZE));
  const wanted = typeof requested === "number" && Number.isInteger(requested) && requested > 0 ? requested : 1;
  const page = Math.min(wanted, pageCount);
  return { page, pageCount, skip: (page - 1) * FINANCE_PAGE_SIZE };
}

/** Today as a calendar day in UTC (YYYY-MM-DD). */
export const todayUtc = (now: Date = new Date()): string => now.toISOString().slice(0, 10);
