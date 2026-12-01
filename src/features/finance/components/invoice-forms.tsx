"use client";

import { useActionState, useRef, useState } from "react";
import { PlusIcon, PrinterIcon, Trash2Icon } from "lucide-react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/form-state";
import { PAYMENT_METHODS, paymentMethodLabels } from "@/server/rbac/finance";

import { SelectField, TextareaField } from "../../projects/components/fields";
import { createInvoiceAction, recordPaymentAction, updateInvoiceAction } from "../actions";

export interface InvoiceLineValues {
  description: string;
  quantity: string;
  unitPrice: string;
}

export interface InvoiceFormValues {
  id: string;
  clientId: string;
  issueDate: string | null;
  dueDate: string | null;
  discount: string;
  taxRate: string | null;
  notes: string | null;
  items: InvoiceLineValues[];
}

const MAX_LINES = 100;
const emptyLine = (key: number): InvoiceLineValues & { key: number } => ({ key, description: "", quantity: "1", unitPrice: "" });

/**
 * Create or edit a draft invoice.
 *
 * The form sends lines, a discount and a tax rate. It has no total fields and
 * shows no totals of its own: the figures are calculated by the server and
 * shown on the draft once it is saved, so what is displayed is always what
 * was stored.
 */
export function InvoiceForm({
  orgSlug,
  currency,
  clients,
  invoice,
  defaultClientId,
  today,
}: {
  orgSlug: string;
  /** The currency amounts are in: the organization's for a new invoice, the draft's own when editing. */
  currency: string;
  clients: { id: string; label: string }[];
  invoice?: InvoiceFormValues;
  defaultClientId?: string;
  today: string;
}) {
  const [state, action, pending] = useActionState(invoice ? updateInvoiceAction : createInvoiceAction, idleState);
  // Lines are controlled, so they survive the form reset that follows a failed submit.
  const [lines, setLines] = useState(() =>
    invoice && invoice.items.length > 0 ? invoice.items.map((item, index) => ({ ...item, key: index })) : [emptyLine(0)],
  );
  // Keys count up from the initial lines: stable between server and browser, never reused.
  const nextKey = useRef(lines.length);
  const itemsError = state.fieldErrors?.items;

  const change = (key: number, field: keyof InvoiceLineValues, value: string) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, [field]: value } : line)));

  return (
    <form action={action} className="space-y-6" noValidate data-testid="invoice-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {invoice ? <input type="hidden" name="invoiceId" value={invoice.id} /> : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-3">
          <SelectField
            name="clientId"
            label="Client"
            state={state}
            required
            defaultValue={invoice?.clientId ?? defaultClientId ?? ""}
            placeholder="Choose a client"
            options={clients.map((client) => ({ value: client.id, label: client.label }))}
            hint="Archived clients are not offered."
          />
        </div>
        <Field
          name="issueDate"
          label="Issue date"
          type="date"
          defaultValue={state.values?.issueDate ?? invoice?.issueDate ?? today}
          state={state}
          hint="Needed before the invoice can be issued."
        />
        <Field
          name="dueDate"
          label="Due date"
          type="date"
          defaultValue={state.values?.dueDate ?? invoice?.dueDate ?? ""}
          state={state}
          hint="On or after the issue date."
        />
        <p className="self-center text-sm text-muted-foreground" data-testid="invoice-currency">
          All amounts are in <span className="font-medium text-foreground">{currency}</span>.
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Line items</legend>
        <ul className="space-y-3" data-testid="invoice-lines">
          {lines.map((line, index) => (
            <li key={line.key} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_7rem_9rem_auto] sm:items-end" data-testid="invoice-line">
              <div className="space-y-1">
                <label htmlFor={`description-${line.key}`} className="text-xs text-muted-foreground">
                  Description (line {index + 1})
                </label>
                <Input
                  id={`description-${line.key}`}
                  name="itemDescription"
                  value={line.description}
                  maxLength={500}
                  onChange={(event) => change(line.key, "description", event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`quantity-${line.key}`} className="text-xs text-muted-foreground">
                  Quantity
                </label>
                <Input
                  id={`quantity-${line.key}`}
                  name="itemQuantity"
                  inputMode="decimal"
                  value={line.quantity}
                  maxLength={14}
                  onChange={(event) => change(line.key, "quantity", event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`unit-price-${line.key}`} className="text-xs text-muted-foreground">
                  Unit price ({currency})
                </label>
                <Input
                  id={`unit-price-${line.key}`}
                  name="itemUnitPrice"
                  inputMode="decimal"
                  value={line.unitPrice}
                  maxLength={14}
                  onChange={(event) => change(line.key, "unitPrice", event.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove line ${index + 1}`}
                disabled={lines.length === 1}
                onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
        {itemsError ? (
          <p role="alert" className="text-xs text-destructive" data-testid="invoice-lines-error">
            {itemsError}
          </p>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={lines.length >= MAX_LINES}
          onClick={() => {
            const key = nextKey.current;
            nextKey.current += 1;
            setLines((current) => [...current, emptyLine(key)]);
          }}
          data-testid="add-invoice-line"
        >
          <PlusIcon aria-hidden="true" />
          Add line
        </Button>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="discount"
          label={`Discount (${currency})`}
          inputMode="decimal"
          maxLength={14}
          defaultValue={state.values?.discount ?? (invoice && invoice.discount !== "" ? invoice.discount : "")}
          state={state}
          hint="Optional. A fixed amount taken off the subtotal, before tax."
        />
        <Field
          name="taxRate"
          label="Tax rate (%)"
          inputMode="decimal"
          maxLength={7}
          defaultValue={state.values?.taxRate ?? invoice?.taxRate ?? ""}
          state={state}
          hint="Optional. Enter the rate that applies to you; leave empty for no tax line. NEXUS does not know or suggest tax rates."
        />
      </div>
      <TextareaField
        name="notes"
        label="Notes on the invoice"
        state={state}
        defaultValue={invoice?.notes ?? ""}
        rows={3}
        maxLength={2000}
        hint="Optional. Printed on the invoice."
      />

      <div className="space-y-2">
        <SubmitButton pending={pending} className="w-full sm:w-auto">
          {invoice ? "Save draft" : "Create draft invoice"}
        </SubmitButton>
        <p className="text-xs text-muted-foreground">
          Subtotal, tax and total are calculated by the server when the draft is saved. A draft has no number until it is issued.
        </p>
      </div>
    </form>
  );
}

/** Records a payment that was received outside NEXUS. */
export function PaymentForm({
  orgSlug,
  invoiceId,
  currency,
  outstanding,
  today,
}: {
  orgSlug: string;
  invoiceId: string;
  currency: string;
  /** The outstanding balance as a plain decimal, offered as the default amount. */
  outstanding: string;
  today: string;
}) {
  const [state, action, pending] = useActionState(recordPaymentAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate data-testid="payment-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          name="amount"
          label={`Amount (${currency})`}
          inputMode="decimal"
          required
          maxLength={14}
          defaultValue={state.values?.amount ?? outstanding}
          state={state}
          hint="At most the outstanding balance."
        />
        <Field name="paidOn" label="Payment date" type="date" required defaultValue={state.values?.paidOn ?? today} state={state} />
        <SelectField
          name="method"
          label="Method"
          state={state}
          required
          defaultValue="BANK_TRANSFER"
          options={PAYMENT_METHODS.map((method) => ({ value: method, label: paymentMethodLabels[method] }))}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="reference"
          label="Reference"
          maxLength={120}
          defaultValue={state.values?.reference ?? ""}
          state={state}
          hint="Optional. A receipt or transaction reference. Do not enter card or account numbers."
        />
        <Field name="notes" label="Notes" maxLength={1000} defaultValue={state.values?.notes ?? ""} state={state} hint="Optional." />
      </div>
      <div className="space-y-2">
        <SubmitButton pending={pending} className="w-full sm:w-auto">
          Record payment
        </SubmitButton>
        <p className="text-xs text-muted-foreground">
          This records what you say was paid. NEXUS is not connected to a bank and does not move or verify money.
        </p>
      </div>
    </form>
  );
}

export function PrintButton() {
  return (
    <Button type="button" variant="outline" onClick={() => window.print()} data-testid="print-invoice">
      <PrinterIcon aria-hidden="true" />
      Print or save as PDF
    </Button>
  );
}
