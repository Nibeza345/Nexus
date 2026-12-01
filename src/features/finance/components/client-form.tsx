"use client";

import { useActionState } from "react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { idleState } from "@/lib/form-state";

import { TextareaField } from "../../projects/components/fields";
import { createClientAction, updateClientAction } from "../actions";

export interface ClientFormValues {
  id: string;
  name: string;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  billingAddress: string | null;
  notes: string | null;
}

/** Create or edit a client. Rendered only for owners and admins; the service decides again on submit. */
export function ClientForm({ orgSlug, client }: { orgSlug: string; client?: ClientFormValues }) {
  const [state, action, pending] = useActionState(client ? updateClientAction : createClientAction, idleState);
  const value = (name: keyof Omit<ClientFormValues, "id">) => state.values?.[name] ?? client?.[name] ?? "";

  return (
    <form action={action} className="space-y-4" noValidate data-testid="client-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {client ? <input type="hidden" name="clientId" value={client.id} /> : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="name" label="Client name" required maxLength={120} defaultValue={value("name")} state={state} hint="The person or business you invoice." />
        <Field name="companyName" label="Company name" maxLength={160} defaultValue={value("companyName")} state={state} hint="Optional." />
        <Field name="email" label="Email" type="email" maxLength={254} defaultValue={value("email")} state={state} hint="Optional. Clients may share an address." />
        <Field name="phone" label="Phone" type="tel" maxLength={40} defaultValue={value("phone")} state={state} hint="Optional." />
      </div>
      <TextareaField
        name="billingAddress"
        label="Billing address"
        state={state}
        defaultValue={client?.billingAddress ?? ""}
        rows={3}
        maxLength={1000}
        hint="Optional. Copied onto each invoice when it is issued."
      />
      <TextareaField
        name="notes"
        label="Internal notes"
        state={state}
        defaultValue={client?.notes ?? ""}
        rows={3}
        maxLength={2000}
        hint="Optional. Never printed on an invoice."
      />
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        {client ? "Save client" : "Create client"}
      </SubmitButton>
    </form>
  );
}
