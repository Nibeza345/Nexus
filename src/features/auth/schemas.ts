import { z } from "zod";

import { checkDisplayName, displayNameMessages } from "@/lib/display-name";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/password-policy";

/**
 * Validation for authentication forms. Shared limits live here so the forms,
 * the Server Actions and the tests agree. These mirror what Better Auth
 * enforces; validating first gives field-level messages and avoids spending
 * a rate-limited request on input that cannot succeed.
 */
const email = z
  .string("Enter your email address.")
  .trim()
  .toLowerCase()
  .max(254, "Enter a valid email address.")
  .pipe(z.email("Enter a valid email address."));

const newPassword = z
  .string("Enter a password.")
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`);

/** An existing password: only bounded, so the policy can change over time. */
const existingPassword = z
  .string("Enter your password.")
  .min(1, "Enter your password.")
  .max(PASSWORD_MAX_LENGTH, "The password is too long.");

const token = z.string().min(16).max(4096);

const confirmed = <T extends { password: string; confirmPassword: string }>(
  value: T,
  context: z.RefinementCtx,
) => {
  if (value.password !== value.confirmPassword) {
    context.addIssue({
      code: "custom",
      path: ["confirmPassword"],
      message: "The passwords do not match.",
    });
  }
};

/**
 * A person's display name, at sign-up and when it is edited. The rule is
 * `checkDisplayName`, the same function the auth layer enforces for a request
 * that does not come through these forms.
 */
const displayName = z.string("Enter your name.").transform((value, context) => {
  const result = checkDisplayName(value);
  if (!result.ok) {
    context.addIssue({ code: "custom", message: displayNameMessages[result.problem] });
    return z.NEVER;
  }
  return result.name;
});

export const signUpSchema = z.object({
  name: displayName,
  email,
  password: newPassword,
});

/** The one personal detail a person can edit: their display name. */
export const profileSchema = z.object({ name: displayName });

export const signInSchema = z.object({
  email,
  password: existingPassword,
});

export const emailOnlySchema = z.object({ email });

export const verifyEmailSchema = z.object({ token });

export const resetPasswordSchema = z
  .object({
    token,
    password: newPassword,
    confirmPassword: z.string("Confirm the password."),
  })
  .superRefine(confirmed);

export const changePasswordSchema = z
  .object({
    currentPassword: existingPassword,
    password: newPassword,
    confirmPassword: z.string("Confirm the password."),
  })
  .superRefine(confirmed)
  .refine((value) => value.password !== value.currentPassword, {
    path: ["password"],
    message: "Choose a password different from the current one.",
  });

export const revokeSessionSchema = z.object({ sessionId: z.uuid() });

/** First message per field, in the shape the forms render. */
export { fieldErrorsOf } from "@/lib/form-state";
