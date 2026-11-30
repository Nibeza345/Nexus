"use client";

import { useActionState, useState } from "react";
import { Loader2Icon } from "lucide-react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { NativeSelect } from "@/components/forms/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { idleState } from "@/lib/form-state";
import { roleLabels, type Role } from "@/server/rbac/roles";

import {
  acceptInvitationAction,
  declineInvitationAction,
  inviteMemberAction,
  resendInvitationAction,
  revokeInvitationAction,
} from "../invitation-actions";

function Pending({ pending }: { pending: boolean }) {
  return pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null;
}

/**
 * Invite form. `roles` is what the server says this viewer may invite with;
 * the service checks the submitted role again against the database.
 */
export function InviteMemberForm({ orgSlug, roles }: { orgSlug: string; roles: Role[] }) {
  const [state, action, pending] = useActionState(inviteMemberAction, idleState);
  const roleError = state.fieldErrors?.role;

  return (
    <form action={action} className="space-y-4" noValidate data-testid="invite-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
        <Field
          name="email"
          label="Email address"
          type="email"
          autoComplete="off"
          placeholder="name@company.com"
          required
          state={state}
        />
        <div className="space-y-1.5">
          <Label htmlFor="invite-role">Role</Label>
          {/* No role is preselected: choosing one is a deliberate act. */}
          <NativeSelect
            id="invite-role"
            name="role"
            defaultValue={state.values?.role ?? ""}
            required
            aria-invalid={roleError ? true : undefined}
            aria-describedby={roleError ? "invite-role-error" : undefined}
          >
            <option value="" disabled>
              Choose a role…
            </option>
            {roles.map((role) => (
              <option key={role} value={role}>
                {roleLabels[role]}
              </option>
            ))}
          </NativeSelect>
          {roleError ? (
            <p id="invite-role-error" className="text-xs text-destructive">
              {roleError}
            </p>
          ) : null}
        </div>
      </div>
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        Send invitation
      </SubmitButton>
    </form>
  );
}

/** Resend and revoke for one pending invitation. */
export function InvitationActions({
  orgSlug,
  invitationId,
  email,
  canResend,
}: {
  orgSlug: string;
  invitationId: string;
  email: string;
  canResend: boolean;
}) {
  const [resendState, resendAction, resendPending] = useActionState(resendInvitationAction, idleState);
  const [revokeState, revokeAction, revokePending] = useActionState(revokeInvitationAction, idleState);
  const [confirming, setConfirming] = useState(false);

  const error = [resendState, revokeState].find((state) => state.status === "error")?.message;
  const hidden = (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invitationId" value={invitationId} />
    </>
  );

  return (
    <div className="flex w-full flex-col items-end gap-1.5 sm:w-auto">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {canResend ? (
          <form action={resendAction}>
            {hidden}
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={resendPending}
              aria-label={`Resend invitation to ${email}`}
            >
              <Pending pending={resendPending} />
              Resend
            </Button>
          </form>
        ) : null}
        <form action={revokeAction} className="flex items-center gap-1.5">
          {hidden}
          {confirming ? (
            <>
              <Button
                type="submit"
                size="sm"
                variant="destructive"
                disabled={revokePending}
                aria-label={`Confirm revoking invitation to ${email}`}
              >
                <Pending pending={revokePending} />
                Confirm
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              aria-label={`Revoke invitation to ${email}`}
              onClick={() => setConfirming(true)}
            >
              Revoke
            </Button>
          )}
        </form>
      </div>
      {error ? (
        <p role="alert" data-testid="invitation-action-error" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Accept and decline, on the invitation page. Each is its own form posting
 * only the token. `canAccept` is false when the visitor is signed out or
 * signed in with a different address; the server decides again either way.
 */
export function RespondToInvitation({ token, canAccept }: { token: string; canAccept: boolean }) {
  const [acceptState, acceptAction, acceptPending] = useActionState(acceptInvitationAction, idleState);
  const [declineState, declineAction, declinePending] = useActionState(declineInvitationAction, idleState);
  const failed = acceptState.status === "error" ? acceptState : declineState;

  return (
    <div className="space-y-3">
      <FormMessage state={failed} />
      {canAccept ? (
        <form action={acceptAction}>
          <input type="hidden" name="token" value={token} />
          <SubmitButton pending={acceptPending}>Accept invitation</SubmitButton>
        </form>
      ) : null}
      <form action={declineAction}>
        <input type="hidden" name="token" value={token} />
        <SubmitButton pending={declinePending} variant="outline">
          Decline
        </SubmitButton>
      </form>
    </div>
  );
}
