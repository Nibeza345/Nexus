import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Notice } from "@/features/auth/components/auth-card";
import { deleteInvoiceAction, issueInvoiceAction, reversePaymentAction, voidInvoiceAction } from "@/features/finance/actions";
import { ActionButton } from "@/features/finance/components/action-button";
import { Amount, formatDay, formatInstant, InvoiceStatusBadge, linkClass, PageNotice } from "@/features/finance/components/display";
import { InvoiceDocument } from "@/features/finance/components/invoice-document";
import { PaymentForm } from "@/features/finance/components/invoice-forms";
import { orNotFound } from "@/features/projects/components/states";
import { getInvoice } from "@/server/finance/invoices";
import { paymentMethodLabels } from "@/server/rbac/finance";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Invoice" };

export default async function InvoicePage({ params, searchParams }: PageProps<"/[orgSlug]/finance/invoices/[invoiceId]">) {
  const { orgSlug, invoiceId } = await params;
  const context = await requireTenant(orgSlug);
  // Not found covers an invoice that does not exist, one in another organization, and a viewer without access to finance.
  const invoice = await orNotFound(getInvoice(context, invoiceId));
  const query = await searchParams;
  const slug = context.organization.slug;
  const base = `/${slug}/finance/invoices`;
  const fields = { orgSlug: slug, invoiceId: invoice.id };
  const isDraft = invoice.status === "DRAFT";
  const issuable = invoice.items.length > 0 && invoice.issueDate !== null && invoice.dueDate !== null;
  const today = new Date().toISOString().slice(0, 10);
  const hasActions = invoice.actions.edit || invoice.actions.issue || invoice.actions.remove || invoice.actions.void;

  return (
    <div className="space-y-8">
      <PageNotice value={query.notice} />

      <header className="space-y-3">
        <Link href={base} className={`text-sm ${linkClass}`}>
          ← Invoices
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
            <span data-testid="invoice-title">{invoice.number ?? "Draft invoice"}</span>
            <InvoiceStatusBadge status={invoice.status} overdue={invoice.overdue} />
          </h1>
          <div className="flex flex-wrap gap-2">
            {invoice.actions.edit ? (
              <Link href={`${base}/${invoice.id}/edit`} className={buttonVariants({ variant: "outline" })} data-testid="edit-invoice-link">
                Edit draft
              </Link>
            ) : null}
            <Link href={`${base}/${invoice.id}/print`} className={buttonVariants({ variant: "outline" })} data-testid="print-view-link">
              Print view
            </Link>
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          For{" "}
          <Link href={`/${slug}/finance/clients/${invoice.clientId}`} className={linkClass}>
            {invoice.clientName}
          </Link>
          {invoice.clientArchived ? " (archived client)" : ""} · Created by {invoice.createdByName} on {formatInstant(invoice.createdAt)}
          {invoice.issuedAt ? ` · Issued on ${formatInstant(invoice.issuedAt)}` : ""}
        </p>
        {invoice.status === "VOID" ? (
          <Notice tone="warning">
            <span data-testid="void-notice">
              Voided{invoice.voidedAt ? ` on ${formatInstant(invoice.voidedAt)}` : ""}. Reason: {invoice.voidReason}. The number {invoice.number} is kept
              and will not be used again.
            </span>
          </Notice>
        ) : null}
      </header>

      {/* The three figures people look for, each named in words. */}
      {isDraft || invoice.status === "VOID" ? null : (
        <dl className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-3" data-testid="invoice-balance">
          <div className="bg-card p-4">
            <dt className="text-xs text-muted-foreground">Total</dt>
            <dd className="mt-1">
              <Amount value={invoice.total} className="text-lg font-semibold" testId="balance-total" />
            </dd>
          </div>
          <div className="bg-card p-4">
            <dt className="text-xs text-muted-foreground">Payments recorded</dt>
            <dd className="mt-1">
              <Amount value={invoice.amountPaid} className="text-lg font-semibold" testId="balance-paid" />
            </dd>
          </div>
          <div className="bg-card p-4">
            <dt className="text-xs text-muted-foreground">Balance outstanding{invoice.overdue ? ` · overdue since ${formatDay(invoice.dueDate)}` : ""}</dt>
            <dd className="mt-1">
              <Amount value={invoice.outstanding} className="text-lg font-semibold" testId="balance-outstanding" />
            </dd>
          </div>
        </dl>
      )}

      <InvoiceDocument invoice={invoice} organizationName={context.organization.name} />

      {isDraft ? null : (
        <section aria-labelledby="payments-heading" className="space-y-3">
          <h2 id="payments-heading" className="text-base font-semibold">
            Payment history
          </h2>
          {invoice.payments.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="no-payments">
              No payments have been recorded against this invoice.
            </p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card" data-testid="payment-list">
              {invoice.payments.map((payment) => (
                <li key={payment.id} className="space-y-2 px-4 py-3" data-testid="payment-row" data-reversed={payment.reversed}>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <Amount value={payment.amount} className={payment.reversed ? "text-muted-foreground line-through" : undefined} />
                      {payment.reversed ? (
                        <Badge variant="outline" className="text-muted-foreground">
                          Reversed: not counted
                        </Badge>
                      ) : null}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDay(payment.paidOn)} · {paymentMethodLabels[payment.method]} · Recorded by {payment.recordedByName}
                    </p>
                  </div>
                  {payment.reference || payment.notes ? (
                    <p className="text-xs break-words text-muted-foreground">
                      {[payment.reference ? `Ref. ${payment.reference}` : null, payment.notes].filter(Boolean).join(" · ")}
                    </p>
                  ) : null}
                  {payment.reversed ? (
                    <p className="text-xs text-muted-foreground" data-testid="reversal-details">
                      Reversed by {payment.reversedByName}
                      {payment.reversedAt ? ` on ${formatInstant(payment.reversedAt)}` : ""}. Reason: {payment.reversalReason}
                    </p>
                  ) : invoice.canRecordPayments && invoice.status !== "VOID" ? (
                    <ActionButton
                      action={reversePaymentAction}
                      fields={{ ...fields, paymentId: payment.id }}
                      label="Reverse this payment"
                      variant="ghost"
                      reason={{
                        label: "Why is this payment being reversed?",
                        hint: "The payment stays in the history, marked reversed, with this reason. A reversal cannot be undone.",
                        confirmLabel: "Reverse payment",
                      }}
                      testId="reverse-payment"
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {invoice.actions.recordPayment ? (
        <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="record-payment-heading">
          <h2 id="record-payment-heading" className="mb-4 text-base font-semibold">
            Record a payment
          </h2>
          <PaymentForm orgSlug={slug} invoiceId={invoice.id} currency={invoice.currency} outstanding={invoice.outstanding.amount} today={today} />
        </section>
      ) : null}

      {hasActions ? (
        <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="invoice-actions-heading">
          <h2 id="invoice-actions-heading" className="text-base font-semibold">
            {isDraft ? "Issue or delete" : "Void"}
          </h2>
          {invoice.actions.issue ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Issuing gives the invoice its number, copies the client’s current details onto it and fixes its contents. It cannot be
                edited afterwards.
                {issuable ? "" : " This draft needs at least one line, an issue date and a due date first."}
              </p>
              {invoice.clientArchived ? (
                <p className="text-sm text-muted-foreground">The client is archived: restore them, or choose another client, before issuing.</p>
              ) : null}
              <ActionButton
                action={issueInvoiceAction}
                fields={fields}
                label="Issue invoice"
                variant="default"
                confirm={{ label: "Confirm: issue this invoice", description: "After this the invoice can only be paid or voided." }}
                testId="issue-invoice"
              />
            </div>
          ) : null}
          {invoice.actions.remove ? (
            <ActionButton
              action={deleteInvoiceAction}
              fields={fields}
              label="Delete draft"
              variant="ghost"
              confirm={{ label: "Confirm delete", description: "A draft has no number, so deleting it leaves no gap." }}
              testId="delete-invoice"
            />
          ) : null}
          {invoice.actions.void ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                An issued invoice is corrected by voiding it and issuing a new one. A void invoice stays in the list with its number.
              </p>
              <ActionButton
                action={voidInvoiceAction}
                fields={fields}
                label="Void invoice"
                variant="destructive"
                reason={{ label: "Why is this invoice being voided?", hint: "Kept with the invoice. Voiding cannot be undone.", confirmLabel: "Void invoice" }}
                testId="void-invoice"
              />
            </div>
          ) : null}
        </section>
      ) : null}
      {invoice.canManage && (invoice.status === "PARTIALLY_PAID" || invoice.status === "PAID") ? (
        <p className="text-sm text-muted-foreground" data-testid="void-blocked">
          An invoice with payments cannot be voided. Reverse its payments first, so the history shows what happened to the money.
        </p>
      ) : null}
      {invoice.canManage ? null : (
        <p className="text-sm text-muted-foreground" data-testid="invoice-read-only">
          Invoices and payments are managed by owners and admins.
        </p>
      )}
    </div>
  );
}
