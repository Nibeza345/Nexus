import { describe, expect, it } from "vitest";

import {
  changePasswordSchema,
  emailOnlySchema,
  fieldErrorsOf,
  resetPasswordSchema,
  revokeSessionSchema,
  signInSchema,
  signUpSchema,
  verifyEmailSchema,
} from "./schemas";

const GOOD_PASSWORD = "correct horse battery";
const TOKEN = "a".repeat(32);

describe("signUpSchema", () => {
  it("trims the name and normalises the email", () => {
    const result = signUpSchema.parse({
      name: "  Amina Keza ",
      email: "  Amina.Keza@Example.COM ",
      password: GOOD_PASSWORD,
    });
    expect(result).toEqual({
      name: "Amina Keza",
      email: "amina.keza@example.com",
      password: GOOD_PASSWORD,
    });
  });

  it("does not trim or alter the password", () => {
    const password = "  spaces are significant  ";
    expect(signUpSchema.parse({ name: "A", email: "a@example.com", password }).password).toBe(password);
  });

  it.each([
    ["11 characters", "a".repeat(11), false],
    ["12 characters", "a".repeat(12), true],
    ["128 characters", "a".repeat(128), true],
    ["129 characters", "a".repeat(129), false],
  ])("password of %s -> valid: %s", (_label, password, valid) => {
    expect(signUpSchema.safeParse({ name: "A", email: "a@example.com", password }).success).toBe(valid);
  });

  it.each(["", "   ", "not-an-email", "a@", "@example.com", "a b@example.com"])(
    "rejects the email %j",
    (email) => {
      const result = signUpSchema.safeParse({ name: "A", email, password: GOOD_PASSWORD });
      expect(result.success).toBe(false);
    },
  );

  it("rejects an empty or over-long name", () => {
    const base = { email: "a@example.com", password: GOOD_PASSWORD };
    expect(signUpSchema.safeParse({ ...base, name: "   " }).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, name: "a".repeat(101) }).success).toBe(false);
  });

  it("rejects missing fields with a message per field", () => {
    const result = signUpSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(Object.keys(fieldErrorsOf(result.error)).sort()).toEqual(["email", "name", "password"]);
    }
  });
});

describe("signInSchema", () => {
  it("accepts any non-empty password, so old passwords keep working if the policy changes", () => {
    expect(signInSchema.safeParse({ email: "a@example.com", password: "short" }).success).toBe(true);
  });

  it("rejects an empty or over-long password", () => {
    expect(signInSchema.safeParse({ email: "a@example.com", password: "" }).success).toBe(false);
    expect(signInSchema.safeParse({ email: "a@example.com", password: "a".repeat(129) }).success).toBe(false);
  });
});

describe("emailOnlySchema", () => {
  it("normalises the email", () => {
    expect(emailOnlySchema.parse({ email: " USER@Example.com " })).toEqual({ email: "user@example.com" });
  });
});

describe("verifyEmailSchema", () => {
  it("bounds the token length", () => {
    expect(verifyEmailSchema.safeParse({ token: TOKEN }).success).toBe(true);
    expect(verifyEmailSchema.safeParse({ token: "short" }).success).toBe(false);
    expect(verifyEmailSchema.safeParse({ token: "a".repeat(5000) }).success).toBe(false);
    expect(verifyEmailSchema.safeParse({}).success).toBe(false);
  });
});

describe("resetPasswordSchema", () => {
  it("accepts matching passwords", () => {
    expect(
      resetPasswordSchema.safeParse({ token: TOKEN, password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD }).success,
    ).toBe(true);
  });

  it("reports a mismatch on the confirmation field", () => {
    const result = resetPasswordSchema.safeParse({
      token: TOKEN,
      password: GOOD_PASSWORD,
      confirmPassword: `${GOOD_PASSWORD}!`,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(fieldErrorsOf(result.error)).toEqual({ confirmPassword: "The passwords do not match." });
    }
  });

  it("requires a token", () => {
    expect(
      resetPasswordSchema.safeParse({ password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD }).success,
    ).toBe(false);
  });
});

describe("changePasswordSchema", () => {
  const valid = { currentPassword: "old password", password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD };

  it("accepts a valid change", () => {
    expect(changePasswordSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects reusing the current password", () => {
    const result = changePasswordSchema.safeParse({
      currentPassword: GOOD_PASSWORD,
      password: GOOD_PASSWORD,
      confirmPassword: GOOD_PASSWORD,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(fieldErrorsOf(result.error)).toHaveProperty("password");
  });

  it("applies the length policy to the new password only", () => {
    expect(changePasswordSchema.safeParse({ ...valid, password: "short", confirmPassword: "short" }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ ...valid, currentPassword: "x" }).success).toBe(true);
  });
});

describe("revokeSessionSchema", () => {
  it("accepts a UUID and nothing else", () => {
    expect(revokeSessionSchema.safeParse({ sessionId: "0193a5e2-7c1b-7d4e-9f3a-2b6c8d0e1f42" }).success).toBe(true);
    expect(revokeSessionSchema.safeParse({ sessionId: "1 OR 1=1" }).success).toBe(false);
    expect(revokeSessionSchema.safeParse({ sessionId: "" }).success).toBe(false);
  });
});

describe("fieldErrorsOf", () => {
  it("keeps the first message for each field", () => {
    const result = signUpSchema.safeParse({ name: "", email: "", password: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      const errors = fieldErrorsOf(result.error);
      expect(errors.name).toBe("Enter your name.");
      expect(errors.password).toMatch(/at least 12/);
    }
  });
});
