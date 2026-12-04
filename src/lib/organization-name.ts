/**
 * The rule for an organization's name. Pure, so the forms' schema and the
 * service apply the same one.
 *
 * A name is one line of visible text. It is shown throughout the product and
 * is written into the subject and body of invitation emails, so a line break
 * or a character that reorders the surrounding text does not belong in it.
 */

export const ORGANIZATION_NAME_MIN = 2;
export const ORGANIZATION_NAME_MAX = 80;

// C0 controls, DEL, and the characters that change text direction (see
// src/lib/display-name.ts for the list).
const NOT_ONE_LINE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** True when the text has a line break, another control character, or a direction control. */
export const hasLineOrDirectionControls = (value: string): boolean => NOT_ONE_LINE.test(value);

/** The name as it will be stored (trimmed), or null when it is not acceptable. */
export function normalizeOrganizationName(value: unknown): string | null {
  if (typeof value !== "string" || hasLineOrDirectionControls(value)) return null;
  const name = value.trim();
  return name.length >= ORGANIZATION_NAME_MIN && name.length <= ORGANIZATION_NAME_MAX ? name : null;
}