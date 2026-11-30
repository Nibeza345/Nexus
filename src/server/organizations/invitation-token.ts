import { createHash, randomBytes } from "node:crypto";

/**
 * Invitation tokens.
 *
 * A token is 32 bytes from the operating system's random source, written as
 * 43 base64url characters. Only its SHA-256 digest is stored: the token
 * itself exists in exactly one place, the link in the email. Someone who can
 * read the database cannot derive a usable link from it.
 *
 * SHA-256 without a salt or key is appropriate here because the input is
 * 256 bits of randomness, not a human-chosen secret: there is nothing to
 * guess or precompute.
 */
export const INVITATION_TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** Minimum time between two sends of the same invitation. */
export const INVITATION_RESEND_COOLDOWN_MS = 60 * 1000;
/** The first send plus at most four resends. */
export const INVITATION_MAX_SENDS = 5;

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateInvitationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(INVITATION_TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashInvitationToken(token) };
}

/** Shape check only. A well-formed token may still match no invitation. */
export function isInvitationToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/** Lowercase and trimmed: the one form in which an invitation email is stored and compared. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** "amina.keza@example.com" -> "a••••@example.com". Enough to recognise, not to harvest. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "••••";
  return `${email.charAt(0)}••••${email.slice(at)}`;
}
