"use client";

import { useActionState, useState } from "react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { NativeSelect } from "@/components/forms/native-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { idleState, type FormState } from "@/lib/form-state";
import { roleLabels, type Role } from "@/server/rbac/roles";

import {
  createOrganizationAction,
  deleteOrganizationAction,
  leaveOrganizationAction,
  transferOwnershipAction,
  updateOrganizationSettingsAction,
} from "../actions";
import { CURRENCIES } from "../options";
import { slugify, SLUG_MAX_LENGTH } from "../slug";

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  );
}

export function CreateOrganizationForm() {
  const [state, action, pending] = useActionState(createOrganizationAction, idleState);
  const [name, setName] = useState(state.values?.name ?? "");
  const [slug, setSlug] = useState(state.values?.slug ?? "");
  // Until the address is edited by hand, it follows the name.
  const [slugEdited, setSlugEdited] = useState(false);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <div className="space-y-1.5">
        <Label htmlFor="name">Organization name</Label>
        <Input
          id="name"
          name="name"
          value={name}
          maxLength={80}
          autoComplete="organization"
          required
          aria-invalid={state.fieldErrors?.name ? true : undefined}
          aria-describedby={state.fieldErrors?.name ? "name-error" : undefined}
          onChange={(event) => {
            setName(event.target.value);
            if (!slugEdited) setSlug(slugify(event.target.value));
          }}
        />
        <FieldError id="name-error" message={state.fieldErrors?.name} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="slug">Address</Label>
        <div className="flex items-center gap-1.5">
          <span aria-hidden="true" className="text-sm text-muted-foreground">
            /
          </span>
          <Input
            id="slug"
            name="slug"
            value={slug}
            maxLength={SLUG_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            className="font-mono"
            aria-invalid={state.fieldErrors?.slug ? true : undefined}
            aria-describedby={state.fieldErrors?.slug ? "slug-error" : "slug-hint"}
            onChange={(event) => {
              setSlug(event.target.value);
              setSlugEdited(true);
            }}
          />
        </div>
        {state.fieldErrors?.slug ? (
          <FieldError id="slug-error" message={state.fieldErrors.slug} />
        ) : (
          <p id="slug-hint" className="text-xs text-muted-foreground">
            Used in your organization&apos;s web address. Lowercase letters, digits and hyphens. It
            cannot be changed later.
          </p>
        )}
      </div>
      <SubmitButton pending={pending}>Create organization</SubmitButton>
    </form>
  );
}

export interface SettingsValues {
  name: string;
  brandColor: string;
  currency: string;
  timezone: string;
}

export function OrganizationSettingsForm({
  orgSlug,
  initial,
  timeZones,
  canEdit,
}: {
  orgSlug: string;
  initial: SettingsValues;
  timeZones: string[];
  canEdit: boolean;
}) {
  const initialState: FormState = { status: "idle", values: { ...initial } };
  const [state, action, pending] = useActionState(updateOrganizationSettingsAction, initialState);
  const values = state.values ?? initial;

  return (
    <form action={action} className="max-w-md space-y-4" noValidate>
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {/* A disabled fieldset disables every control in it at once. */}
      <fieldset disabled={!canEdit} className="space-y-4">
        <Field name="name" label="Organization name" maxLength={80} required state={state} />
        <Field
          name="brandColor"
          label="Brand colour"
          placeholder="#4f46e5"
          maxLength={7}
          hint="Optional. A hex colour used for your organization's icon."
          className="font-mono"
          state={state}
        />
        <div className="space-y-1.5">
          <Label htmlFor="currency">Currency</Label>
          <NativeSelect
            id="currency"
            name="currency"
            defaultValue={values.currency}
            aria-invalid={state.fieldErrors?.currency ? true : undefined}
          >
            {CURRENCIES.map(([code, label]) => (
              <option key={code} value={code}>
                {code} · {label}
              </option>
            ))}
          </NativeSelect>
          <FieldError id="currency-error" message={state.fieldErrors?.currency} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="timezone">Time zone</Label>
          <NativeSelect
            id="timezone"
            name="timezone"
            defaultValue={values.timezone}
            aria-invalid={state.fieldErrors?.timezone ? true : undefined}
          >
            {timeZones.map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll("_", " ")}
              </option>
            ))}
          </NativeSelect>
          <FieldError id="timezone-error" message={state.fieldErrors?.timezone} />
        </div>
      </fieldset>
      {canEdit ? (
        <SubmitButton pending={pending} size="default" className="w-auto">
          Save settings
        </SubmitButton>
      ) : null}
    </form>
  );
}

export function LeaveOrganizationForm({ orgSlug }: { orgSlug: string }) {
  const [state, action, pending] = useActionState(leaveOrganizationAction, idleState);
  const [confirming, setConfirming] = useState(false);

  return (
    <form action={action} className="space-y-3">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton pending={pending} size="default" variant="destructive" className="w-auto">
            Yes, leave this organization
          </SubmitButton>
          <button
            type="button"
            className="text-sm text-muted-foreground underline-offset-4 hover:underline"
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="rounded-lg border px-2.5 py-1.5 text-sm font-medium hover:bg-muted"
          onClick={() => setConfirming(true)}
        >
          Leave organization
        </button>
      )}
    </form>
  );
}

export function TransferOwnershipForm({
  orgSlug,
  candidates,
}: {
  orgSlug: string;
  candidates: { id: string; name: string; role: Role }[];
}) {
  const [state, action, pending] = useActionState(transferOwnershipAction, idleState);
  // Handing over ownership cannot be undone by the person doing it: they become an admin, and only the
  // new owner could hand it back. So it is asked twice, like leaving and deleting.
  const [confirming, setConfirming] = useState(false);

  if (candidates.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        There is no other active member to transfer ownership to yet.
      </p>
    );
  }

  return (
    <form action={action} className="max-w-md space-y-3">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <div className="space-y-1.5">
        <Label htmlFor="transfer-member">New owner</Label>
        <NativeSelect id="transfer-member" name="memberId" defaultValue="" required>
          <option value="" disabled>
            Choose a member
          </option>
          {candidates.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.name} ({roleLabels[candidate.role]})
            </option>
          ))}
        </NativeSelect>
      </div>
      {confirming ? (
        <div className="space-y-2 rounded-lg border p-3" role="group" aria-label="Confirm transfer of ownership" data-testid="transfer-confirmation">
          <p className="text-sm text-muted-foreground">
            The person you chose becomes an owner at once and you become an admin. You will not be able to take ownership back yourself.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton pending={pending} size="default" variant="destructive" className="w-auto">
              Yes, transfer ownership
            </SubmitButton>
            <button
              type="button"
              className="text-sm text-muted-foreground underline-offset-4 hover:underline"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="rounded-lg border px-2.5 py-1.5 text-sm font-medium hover:bg-muted" onClick={() => setConfirming(true)}>
          Transfer ownership
        </button>
      )}
    </form>
  );
}

export function DeleteOrganizationForm({ orgSlug }: { orgSlug: string }) {
  const [state, action, pending] = useActionState(deleteOrganizationAction, idleState);

  return (
    <form action={action} className="max-w-md space-y-3">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <div className="space-y-1.5">
        <Label htmlFor="confirmation">
          Type <span className="font-mono">{orgSlug}</span> to confirm
        </Label>
        <Input
          id="confirmation"
          name="confirmation"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="font-mono"
          required
        />
      </div>
      <SubmitButton pending={pending} size="default" variant="destructive" className="w-auto">
        Delete organization
      </SubmitButton>
    </form>
  );
}
