import { describe, expect, it } from "vitest";

import { authErrorMessages, authErrors, toAuthError } from "./errors";

describe("toAuthError", () => {
  it.each([
    [401, "INVALID_EMAIL_OR_PASSWORD", "invalid_credentials"],
    [403, "EMAIL_NOT_VERIFIED", "email_not_verified"],
    [400, "INVALID_TOKEN", "invalid_token"],
    [401, "TOKEN_EXPIRED", "invalid_token"],
    [400, "PASSWORD_TOO_SHORT", "password_too_short"],
    [400, "PASSWORD_TOO_LONG", "password_too_long"],
    [400, "INVALID_PASSWORD", "incorrect_password"],
    [400, "VALIDATION_ERROR", "invalid_input"],
  ] as const)("maps %i %s to %s", (status, code, expected) => {
    expect(toAuthError(status, code)).toBe(expected);
  });

  it("maps 429 to rate_limited whatever the code says", () => {
    expect(toAuthError(429, undefined)).toBe("rate_limited");
    expect(toAuthError(429, "INVALID_EMAIL_OR_PASSWORD")).toBe("rate_limited");
  });

  it.each([
    [401, "unauthenticated"],
    [403, "forbidden"],
    [400, "invalid_input"],
    [422, "invalid_input"],
    [500, "unknown"],
    [502, "unknown"],
    [418, "unknown"],
  ] as const)("falls back on the status %i when the code is unrecognised", (status, expected) => {
    expect(toAuthError(status, "SOME_NEW_LIBRARY_CODE")).toBe(expected);
    expect(toAuthError(status, undefined)).toBe(expected);
  });

  it("never lets an unexpected code through, including prototype keys and non-strings", () => {
    for (const code of ["constructor", "__proto__", "toString", 42, null, { code: "x" }]) {
      expect(authErrors).toContain(toAuthError(500, code));
      expect(toAuthError(500, code)).toBe("unknown");
    }
  });
});

describe("authErrorMessages", () => {
  it("has user-facing copy for every error", () => {
    for (const error of authErrors) {
      expect(authErrorMessages[error], error).toMatch(/\S/);
    }
  });

  it("does not distinguish a wrong password from an unknown email", () => {
    expect(authErrorMessages.invalid_credentials).not.toMatch(/not found|no account|does not exist|unknown/i);
  });
});
