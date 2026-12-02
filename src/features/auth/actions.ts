"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { safeRedirectPath } from "@/lib/safe-redirect";
import { confirmEmailToken, dispatchAuth } from "@/server/auth/dispatch";
import { authErrorMessages, type AuthError } from "@/server/auth/errors";
import {
  ACCOUNT_PATH,
  findOwnSessionToken,
  requireSession,
  SIGN_IN_PATH,
  SIGNED_IN_HOME,
} from "@/server/auth/session";

import type { FormState } from "@/lib/form-state";
import { accountPathWithNotice } from "./notices";
import {
  changePasswordSchema,
  emailOnlySchema,
  fieldErrorsOf,
  profileSchema,
  resetPasswordSchema,
  revokeSessionSchema,
  signInSchema,
  signUpSchema,
  verifyEmailSchema,
} from "./schemas";

/**
 * Authentication Server Actions.
 *
 * Each one validates its input with Zod, performs the request through
 * `dispatchAuth` (rate-limited, origin-checked), and returns either a
 * redirect or a `FormState` built from a closed set of messages. Nothing
 * from Better Auth or the database is passed through.
 */

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

const failure = (error: AuthError, values?: Record<string, string>): FormState => ({
  status: "error",
  code: error,
  message: authErrorMessages[error],
  values,
});

/** Same wording whether or not the address has an account. */
const CHECK_INBOX =
  "If that address can receive mail from us, a message is on its way. It can take a minute to arrive.";

export async function signUpAction(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { name: text(form, "name"), email: text(form, "email") };
  const parsed = signUpSchema.safeParse({ ...values, password: text(form, "password") });
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
  }

  const result = await dispatchAuth("/sign-up/email", { method: "POST", body: parsed.data });
  if (!result.ok) return failure(result.error, values);

  // Identical for a new address and one that already has an account.
  redirect("/verify-email?sent=1");
}

export async function signInAction(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { email: text(form, "email") };
  const parsed = signInSchema.safeParse({ ...values, password: text(form, "password") });
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
  }

  const result = await dispatchAuth("/sign-in/email", { method: "POST", body: parsed.data });
  if (!result.ok) return failure(result.error, values);

  redirect(safeRedirectPath(text(form, "next"), SIGNED_IN_HOME));
}

export async function signOutAction(): Promise<void> {
  await dispatchAuth("/sign-out", { method: "POST", body: {} });
  redirect(SIGN_IN_PATH);
}

export async function verifyEmailAction(_previous: FormState, form: FormData): Promise<FormState> {
  const parsed = verifyEmailSchema.safeParse({ token: text(form, "token") });
  if (!parsed.success) return failure("invalid_token");

  // Not an HTTP request to the auth API: that route is disabled so a link
  // fetch can never verify an address. Only this action, behind the button.
  const result = await confirmEmailToken(parsed.data.token);
  if (!result.ok) return failure(result.error);

  // First use of the link signs the user in. A repeat use verifies nothing
  // new and starts no session, so the user signs in normally.
  redirect(result.sessionStarted ? `${SIGNED_IN_HOME}?notice=verified` : `${SIGN_IN_PATH}?verified=1`);
}

export async function resendVerificationAction(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { email: text(form, "email") };
  const parsed = emailOnlySchema.safeParse(values);
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
  }

  const result = await dispatchAuth("/send-verification-email", { method: "POST", body: parsed.data });
  if (!result.ok && result.error === "rate_limited") return failure("rate_limited", values);

  // Every other outcome reads the same, including "no such account" and
  // "already verified".
  return { status: "success", message: CHECK_INBOX };
}

export async function requestPasswordResetAction(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { email: text(form, "email") };
  const parsed = emailOnlySchema.safeParse(values);
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
  }

  const result = await dispatchAuth("/request-password-reset", { method: "POST", body: parsed.data });
  if (!result.ok && result.error === "rate_limited") return failure("rate_limited", values);

  return { status: "success", message: CHECK_INBOX };
}

export async function resetPasswordAction(_previous: FormState, form: FormData): Promise<FormState> {
  const parsed = resetPasswordSchema.safeParse({
    token: text(form, "token"),
    password: text(form, "password"),
    confirmPassword: text(form, "confirmPassword"),
  });
  if (!parsed.success) {
    const fieldErrors = fieldErrorsOf(parsed.error);
    return fieldErrors.token ? failure("invalid_token") : { status: "error", fieldErrors };
  }

  const result = await dispatchAuth("/reset-password", {
    method: "POST",
    body: { token: parsed.data.token, newPassword: parsed.data.password },
  });
  if (!result.ok) return failure(result.error);

  redirect(`${SIGN_IN_PATH}?reset=1`);
}

export async function changePasswordAction(_previous: FormState, form: FormData): Promise<FormState> {
  await requireSession(ACCOUNT_PATH);

  const parsed = changePasswordSchema.safeParse({
    currentPassword: text(form, "currentPassword"),
    password: text(form, "password"),
    confirmPassword: text(form, "confirmPassword"),
  });
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error) };
  }

  const result = await dispatchAuth("/change-password", {
    method: "POST",
    // Other sessions are always revoked; the server enforces it regardless.
    body: { currentPassword: parsed.data.currentPassword, newPassword: parsed.data.password },
  });
  if (!result.ok) {
    return result.error === "incorrect_password"
      ? { status: "error", code: result.error, fieldErrors: { currentPassword: authErrorMessages.incorrect_password } }
      : failure(result.error);
  }

  // Redirect rather than return a success state: the new session cookie
  // re-renders the page and remounts this form, which would drop the state.
  redirect(accountPathWithNotice("password-changed"));
}

/**
 * Changes the signed-in person's display name. The request names nobody: the
 * account is the one the session cookie belongs to, and the auth layer
 * accepts a name and nothing else (see the `/update-user` hook).
 */
export async function updateProfileAction(_previous: FormState, form: FormData): Promise<FormState> {
  await requireSession(ACCOUNT_PATH);

  const values = { name: text(form, "name") };
  const parsed = profileSchema.safeParse(values);
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };
  }

  const result = await dispatchAuth("/update-user", { method: "POST", body: { name: parsed.data.name } });
  if (!result.ok) return failure(result.error, values);

  // The name is shown throughout every organization the person belongs to.
  revalidatePath("/", "layout");
  redirect(accountPathWithNotice("profile-saved"));
}

export async function revokeSessionAction(_previous: FormState, form: FormData): Promise<FormState> {
  await requireSession(ACCOUNT_PATH);

  const parsed = revokeSessionSchema.safeParse({ sessionId: text(form, "sessionId") });
  if (!parsed.success) return failure("invalid_input");

  // The browser sends a session id. Its token is looked up among the
  // caller's own sessions only, so another user's session cannot be named.
  const token = await findOwnSessionToken(parsed.data.sessionId);
  if (token) {
    const result = await dispatchAuth("/revoke-session", { method: "POST", body: { token } });
    if (!result.ok) return failure(result.error);
  }

  revalidatePath(ACCOUNT_PATH);
  redirect(accountPathWithNotice("device-signed-out"));
}

export async function revokeOtherSessionsAction(_previous: FormState, _form: FormData): Promise<FormState> {
  await requireSession(ACCOUNT_PATH);

  const result = await dispatchAuth("/revoke-other-sessions", { method: "POST", body: {} });
  if (!result.ok) return failure(result.error);

  revalidatePath(ACCOUNT_PATH);
  redirect(accountPathWithNotice("devices-signed-out"));
}
