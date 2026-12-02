"use client";

import { useActionState } from "react";
import { Loader2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/password-policy";

import {
  changePasswordAction,
  revokeOtherSessionsAction,
  revokeSessionAction,
  signOutAction,
  updateProfileAction,
} from "../actions";
import { idleState } from "@/lib/form-state";
import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";

/** The display name. It is the only personal detail that can be edited here. */
export function ProfileForm({ name }: { name: string }) {
  const [state, action, pending] = useActionState(updateProfileAction, idleState);

  return (
    <form action={action} className="max-w-sm space-y-4" noValidate data-testid="profile-form">
      <FormMessage state={state} />
      <Field
        name="name"
        label="Display name"
        autoComplete="name"
        maxLength={100}
        required
        defaultValue={state.values?.name ?? name}
        hint="Shown to other members of your organizations, next to what you do."
        state={state}
      />
      <SubmitButton pending={pending} size="default" className="w-auto">
        Save name
      </SubmitButton>
    </form>
  );
}

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, idleState);

  return (
    <form action={action} className="max-w-sm space-y-4" noValidate>
      <FormMessage state={state} />
      <Field
        name="currentPassword"
        label="Current password"
        type="password"
        autoComplete="current-password"
        maxLength={PASSWORD_MAX_LENGTH}
        required
        state={state}
      />
      <Field
        name="password"
        label="New password"
        type="password"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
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
      <SubmitButton pending={pending} size="default" className="w-auto">
        Change password
      </SubmitButton>
    </form>
  );
}

export function RevokeSessionButton({ sessionId, label }: { sessionId: string; label: string }) {
  const [state, action, pending] = useActionState(revokeSessionAction, idleState);

  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="sessionId" value={sessionId} />
      {state.status === "error" ? (
        <span role="alert" className="text-xs text-destructive">
          {state.message}
        </span>
      ) : null}
      <Button type="submit" variant="outline" size="sm" disabled={pending} aria-label={`Sign out ${label}`}>
        {pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null}
        Sign out
      </Button>
    </form>
  );
}

export function RevokeOtherSessionsForm() {
  const [state, action, pending] = useActionState(revokeOtherSessionsAction, idleState);

  return (
    <form action={action} className="space-y-3">
      <FormMessage state={state} />
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null}
        Sign out all other devices
      </Button>
    </form>
  );
}

export function SignOutButton() {
  return (
    <form action={signOutAction}>
      <Button type="submit" variant="ghost" size="sm">
        Sign out
      </Button>
    </form>
  );
}
