/**
 * CSV encoding for exports. Pure.
 *
 * Two separate dangers are handled, in this order:
 *
 * 1. Formula injection. A spreadsheet treats a cell that starts with `=`,
 *    `+`, `-` or `@` as a formula, and some treat a leading tab or carriage
 *    return the same way. A project called `=HYPERLINK(...)` must arrive as
 *    text. Any text cell whose first non-space character is one of those is
 *    prefixed with an apostrophe, which spreadsheets read as "this is text".
 *    Leading whitespace is included in the test because some applications
 *    trim it before deciding.
 *
 * 2. CSV syntax (RFC 4180). A cell containing a comma, a double quote or a
 *    line break is wrapped in double quotes with inner quotes doubled.
 *
 * Numbers produced by the application (counts, amounts as decimal strings)
 * are passed as `number` or through `trusted`, and are written as they are:
 * they are never user input, and prefixing them would turn figures into text.
 */

export type CsvValue = string | number | null | undefined;

const FORMULA_TRIGGER = /^[\s]*[=+\-@]|^[\t\r]/;
const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;

/** A value the application itself produced (a decimal amount, a date), exempt from the formula guard. */
export class Trusted {
  constructor(readonly text: string) {}
}
export const trusted = (text: string): Trusted => new Trusted(text);

const quote = (text: string): string => (NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export function csvCell(value: CsvValue | Trusted): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (value instanceof Trusted) return quote(value.text);
  // NUL cannot be represented in a spreadsheet cell and is dropped.
  const text = value.replaceAll("\u0000", "");
  return quote(FORMULA_TRIGGER.test(text) ? `'${text}` : text);
}

export const csvRow = (cells: readonly (CsvValue | Trusted)[]): string => `${cells.map(csvCell).join(",")}\r\n`;

/** A byte-order mark, so spreadsheet applications read the file as UTF-8. */
export const CSV_BOM = "﻿";

/** A file name from fixed parts only: nothing a user typed goes into a response header. */
export function csvFileName(report: string, period: { from: string | null; to: string }): string {
  return `nexus-${report}-${period.from ?? "all"}-to-${period.to}.csv`;
}
