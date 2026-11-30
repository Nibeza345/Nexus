/**
 * The closed set of authentication failures NEXUS shows to a user.
 *
 * Better Auth's response is never passed through: its status and code are
 * mapped onto this list and anything unrecognised becomes "unknown". That is
 * what guarantees no library message, stack, SQL or token reaches a client.
 */
export const authErrors = [
  "invalid_credentials",
  "email_not_verified",
  "rate_limited",
  "invalid_token",
  "password_too_short",
  "password_too_long",
  "incorrect_password",
  "invalid_input",
  "unauthenticated",
  "forbidden",
  "unknown",
] as const;

export type AuthError = (typeof authErrors)[number];

const BY_CODE: Record<string, AuthError> = {
  INVALID_EMAIL_OR_PASSWORD: "invalid_credentials",
  INVALID_EMAIL: "invalid_credentials",
  EMAIL_NOT_VERIFIED: "email_not_verified",
  INVALID_TOKEN: "invalid_token",
  TOKEN_EXPIRED: "invalid_token",
  PASSWORD_TOO_SHORT: "password_too_short",
  PASSWORD_TOO_LONG: "password_too_long",
  INVALID_PASSWORD: "incorrect_password",
  VALIDATION_ERROR: "invalid_input",
};

export function toAuthError(status: number, code: unknown): AuthError {
  if (status === 429) return "rate_limited";
  if (typeof code === "string" && Object.hasOwn(BY_CODE, code)) {
    return BY_CODE[code] as AuthError;
  }
  if (status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 400 || status === 422) return "invalid_input";
  return "unknown";
}

/**
 * User-facing copy. Deliberately uninformative where detail would help an
 * attacker: a wrong password and an unknown email read the same.
 */
export const authErrorMessages: Record<AuthError, string> = {
  invalid_credentials: "The email or password is incorrect.",
  email_not_verified: "Confirm your email address before signing in.",
  rate_limited: "Too many attempts. Wait a moment and try again.",
  invalid_token: "This link is invalid or has expired. Request a new one.",
  password_too_short: "The password is too short.",
  password_too_long: "The password is too long.",
  incorrect_password: "The current password is incorrect.",
  invalid_input: "Check the details you entered and try again.",
  unauthenticated: "Sign in to continue.",
  forbidden: "This request could not be completed.",
  unknown: "Something went wrong. Try again.",
};
