/**
 * The rule for a person's display name. Pure, so the account form's schema
 * and the auth layer's request hook apply exactly the same one.
 */

/** The longest display name a person can have. The same limit as at sign-up. */
export const DISPLAY_NAME_MAX = 100;

/**
 * A display name as it will be stored: trimmed, inner whitespace collapsed.
 * Null when it is not acceptable: empty, too long, not text, or containing
 * control characters (a name is one line, shown in many places).
 */
export function normalizeDisplayName(value: unknown): string | null {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= DISPLAY_NAME_MAX ? name : null;
}
