"use client";

import { useActionState, useState } from "react";
import { Loader2Icon } from "lucide-react";

import { NativeSelect } from "@/components/forms/native-select";
import { Button } from "@/components/ui/button";
import { idleState, type FormState } from "@/lib/form-state";
import { roleLabels, type MemberStatus, type Role } from "@/server/rbac/roles";

import {
  changeMemberRoleAction,
  reactivateMemberAction,
  removeMemberAction,
  suspendMemberAction,
} from "../actions";

type Action = (state: FormState, form: FormData) => Promise<FormState>;

function Pending({ pending }: { pending: boolean }) {
  return pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null;
}

/**
 * Management controls for one member. The server decided which of these to
 * render from the viewer's role; hiding a control is a courtesy, and every
 * action is authorized again on the server against current database state.
 */
export function MemberActions({
  orgSlug,
  memberId,
  memberName,
  role,
  status,
  assignableRoles,
}: {
  orgSlug: string;
  memberId: string;
  memberName: string;
  role: Role;
  status: MemberStatus;
  assignableRoles: Role[];
}) {
  const [roleState, roleAction, rolePending] = useActionState(changeMemberRoleAction, idleState);
  const [statusState, statusAction, statusPending] = useActionState<FormState, FormData>(
    (status === "SUSPENDED" ? reactivateMemberAction : suspendMemberAction) as Action,
    idleState,
  );
  const [removeState, removeAction, removePending] = useActionState(removeMemberAction, idleState);
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);

  const error = [roleState, statusState, removeState].find((state) => state.status === "error")?.message;
  const hidden = (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="memberId" value={memberId} />
    </>
  );
  const otherRoles = assignableRoles.filter((candidate) => candidate !== role);

  return (
    <div className="flex w-full flex-col items-end gap-1.5 sm:w-auto">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {status === "ACTIVE" && otherRoles.length > 0 ? (
          <form action={roleAction} className="flex items-center gap-1.5">
            {hidden}
            {/* No role is preselected: promoting someone, to owner above
                all, must be a deliberate choice, never a default. */}
            <NativeSelect
              name="role"
              defaultValue=""
              required
              aria-label={`New role for ${memberName}`}
              className="h-7 w-auto"
            >
              <option value="" disabled>
                New role…
              </option>
              {otherRoles.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {roleLabels[candidate]}
                </option>
              ))}
            </NativeSelect>
            <Button type="submit" size="sm" variant="outline" disabled={rolePending} aria-label={`Change role of ${memberName}`}>
              <Pending pending={rolePending} />
              Change role
            </Button>
          </form>
        ) : null}

        <form action={statusAction}>
          {hidden}
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={statusPending}
            aria-label={`${status === "SUSPENDED" ? "Reactivate" : "Suspend"} ${memberName}`}
          >
            <Pending pending={statusPending} />
            {status === "SUSPENDED" ? "Reactivate" : "Suspend"}
          </Button>
        </form>

        <form action={removeAction} className="flex items-center gap-1.5">
          {hidden}
          {confirmingRemoval ? (
            <>
              <Button type="submit" size="sm" variant="destructive" disabled={removePending} aria-label={`Confirm removing ${memberName}`}>
                <Pending pending={removePending} />
                Confirm
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmingRemoval(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              aria-label={`Remove ${memberName}`}
              onClick={() => setConfirmingRemoval(true)}
            >
              Remove
            </Button>
          )}
        </form>
      </div>
      {error ? (
        <p role="alert" data-testid="member-action-error" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
