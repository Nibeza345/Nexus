"use client";

import { useActionState } from "react";
import Link from "next/link";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/password-policy";

import {
  requestPasswordResetAction,
  resendVerificationAction,
  resetPasswordAction,
  signInAction,
  signUpAction,
  verifyEmailAction,
} from "../actions";
import { idleState } from "@/lib/form-state";
import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";

const PASSWORD_HINT = `At least ${PASSWORD_MIN_LENGTH} characters. A phrase of several words works well.`;

export function SignUpForm() {
  const [state, action, pending] = useActionState(signUpAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <Field name="name" label="Full name" autoComplete="name" required state={state} />
      <Field name="email" label="Work email" type="email" autoComplete="email" required state={state} />
      <Field
        name="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        hint={PASSWORD_HINT}
        required
        state={state}
      />
      <SubmitButton pending={pending}>Create account</SubmitButton>
    </form>
  );
}

export function SignInForm({ next }: { next?: string }) {
  const [state, action, pending] = useActionState(signInAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      {state.code === "email_not_verified" ? (
        <p className="text-sm text-muted-foreground">
          Lost the email?{" "}
          <Link href="/verify-email" className="font-medium text-primary underline-offset-4 hover:underline">
            Send a new confirmation link
          </Link>
          .
        </p>
      ) : null}
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field name="email" label="Email" type="email" autoComplete="email" required state={state} />
      <div className="space-y-1.5">
        <Field
          name="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          maxLength={PASSWORD_MAX_LENGTH}
          required
          state={state}
        />
        <p className="text-right text-xs">
          <Link href="/forgot-password" className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Forgot your password?
          </Link>
        </p>
      </div>
      <SubmitButton pending={pending}>Sign in</SubmitButton>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <Field name="email" label="Email" type="email" autoComplete="email" required state={state} />
      <SubmitButton pending={pending}>Send reset link</SubmitButton>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      {state.code === "invalid_token" ? (
        <p className="text-sm">
          <Link href="/forgot-password" className="font-medium text-primary underline-offset-4 hover:underline">
            Request a new reset link
          </Link>
        </p>
      ) : null}
      <input type="hidden" name="token" value={token} />
      <Field
        name="password"
        label="New password"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        hint={PASSWORD_HINT}
        required
        state={state}
      />
      <Field
        name="confirmPassword"
        label="Confirm new password"
        type="password"
        autoComplete="new-password"
        maxLength={PASSWORD_MAX_LENGTH}
        required
        state={state}
      />
      <SubmitButton pending={pending}>Set new password</SubmitButton>
    </form>
  );
}

/**
 * The confirmation step behind an emailed link. Verification happens on this
 * POST, not when the page is opened, so a mail scanner that fetches the link
 * cannot verify the address or take the sign-in.
 */
export function ConfirmEmailForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(verifyEmailAction, idleState);

  return (
    <div className="space-y-6">
      <form action={action} className="space-y-4">
        <FormMessage state={state} />
        <input type="hidden" name="token" value={token} />
        <SubmitButton pending={pending}>Confirm my email</SubmitButton>
      </form>
      {state.status === "error" ? (
        <div className="space-y-3 border-t pt-6">
          <p className="text-sm font-medium">Send a new link</p>
          <ResendVerificationForm />
        </div>
      ) : null}
    </div>
  );
}

export function ResendVerificationForm() {
  const [state, action, pending] = useActionState(resendVerificationAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <Field name="email" label="Email" type="email" autoComplete="email" required state={state} />
      <SubmitButton pending={pending} variant="outline">
        Send confirmation link
      </SubmitButton>
    </form>
  );
}
