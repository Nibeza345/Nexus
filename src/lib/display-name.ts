/**
 * The rule for a person's display name. Pure, so the sign-up and account
 * forms' schemas and the auth layer's request hook apply exactly the same one.
 */

/** The longest display name a person can have. */
export const DISPLAY_NAME_MAX = 100;

/** Why a value is not an acceptable display name. */
export type DisplayNameProblem = "empty" | "too-long" | "control" | "direction" | "no-letter";

export type DisplayNameResult = { ok: true; name: string } | { ok: false; problem: DisplayNameProblem };

// C0 controls and DEL: a name is one line of text.
const CONTROL = /[\u0000-\u001f\u007f]/;

// Characters that change the direction text is laid out in: the Arabic letter
// mark, the left-to-right and right-to-left marks, and the embedding,
// override and isolate controls. In a name they are invisible and can make
// the text around it (a role, an amount, another person's name) read in a
// different order from the one it has. Zero-width joiners (U+200C, U+200D)
// are not in this set: several scripts and many emoji need them.
const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

// At least one letter or digit in any script. A name made only of spaces,
// punctuation or invisible characters would show as a blank where a person
// should be.
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

// Four characters that Unicode classes as letters but that draw nothing: the
// Hangul fillers. They do not count towards "at least one letter".
const INVISIBLE_LETTERS = /[\u115f\u1160\u3164\uffa0]/g;

/**
 * Checks a display name and returns it as it will be stored (trimmed, inner
 * whitespace collapsed), or the reason it is refused.
 */
export function checkDisplayName(value: unknown): DisplayNameResult {
  if (typeof value !== "string") return { ok: false, problem: "empty" };
  if (CONTROL.test(value)) return { ok: false, problem: "control" };
  if (DIRECTION.test(value)) return { ok: false, problem: "direction" };
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length < 1) return { ok: false, problem: "empty" };
  if (name.length > DISPLAY_NAME_MAX) return { ok: false, problem: "too-long" };
  if (!LETTER_OR_NUMBER.test(name.replace(INVISIBLE_LETTERS, ""))) return { ok: false, problem: "no-letter" };
  return { ok: true, name };
}

/** A display name as it will be stored, or null when it is not acceptable. */
export function normalizeDisplayName(value: unknown): string | null {
  const result = checkDisplayName(value);
  return result.ok ? result.name : null;
}

/** What to tell the person, for each reason. */
export const displayNameMessages: Record<DisplayNameProblem, string> = {
  empty: "Enter your name.",
  "too-long": `Use at most ${DISPLAY_NAME_MAX} characters, on one line.`,
  control: `Use at most ${DISPLAY_NAME_MAX} characters, on one line.`,
  direction: "Remove the hidden formatting characters from the name.",
  "no-letter": "Use a name with at least one letter or number.",
};
