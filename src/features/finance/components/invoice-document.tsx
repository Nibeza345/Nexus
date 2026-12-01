import type { InvoiceDetail } from "@/server/finance/invoices";
import { invoiceStatusLabels, paymentMethodLabels } from "@/server/rbac/finance";

import { Amount, formatDay } from "./display";

/**
 * The invoice as a document: who it is from and to, its lines, its figures,
 * and what has been recorded as paid. Used on the invoice page and on the
 * print view, so both always show the same thing.
 *
 * Everything shown comes from the stored invoice. Once issued, the client
 * block is the copy taken at issuance. There are no payment instructions and
 * no bank details: NEXUS stores none, and none are made up here.
 */
export function InvoiceDocument({ invoice, organizationName }: { invoice: InvoiceDetail; organizationName: string }) {
  const outstanding = invoice.outstanding;
  const activePayments = invoice.payments.filter((payment) => !payment.reversed);
  const isDraft = invoice.status === "DRAFT";
  const isVoid = invoice.status === "VOID";

  return (
    <article
      className="space-y-6 rounded-xl border bg-card p-4 sm:p-6 print:rounded-none print:border-0 print:bg-white print:p-0 print:text-black"
      data-testid="invoice-document"
    >
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-lg font-semibold" data-testid="document-organization">
            {organizationName}
          </p>
          <p className="text-xs text-muted-foreground print:text-neutral-600">Invoice</p>
        </div>
        <div className="text-right">
          <p className="text-lg font-semibold tabular" data-testid="document-number">
            {invoice.number ?? "DRAFT"}
          </p>
          <p className="text-xs text-muted-foreground print:text-neutral-600" data-testid="document-status">
            {isDraft ? "Draft: not issued, no number yet" : isVoid ? "VOID: this invoice has been withdrawn" : invoiceStatusLabels[invoice.status]}
            {invoice.overdue ? " · Overdue" : ""}
          </p>
        </div>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 print:grid-cols-2">
        <div data-testid="document-client">
          <p className="text-xs text-muted-foreground print:text-neutral-600">Billed to</p>
          <p className="text-sm font-medium">{invoice.clientName}</p>
          {invoice.clientCompany ? <p className="text-sm">{invoice.clientCompany}</p> : null}
          {invoice.clientAddress ? <p className="text-sm whitespace-pre-wrap">{invoice.clientAddress}</p> : null}
          {invoice.clientEmail ? <p className="text-sm break-all">{invoice.clientEmail}</p> : null}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 self-start text-sm sm:justify-self-end print:justify-self-end">
          <dt className="text-muted-foreground print:text-neutral-600">Issue date</dt>
          <dd className="text-right tabular">{formatDay(invoice.issueDate)}</dd>
          <dt className="text-muted-foreground print:text-neutral-600">Due date</dt>
          <dd className="text-right tabular">{formatDay(invoice.dueDate)}</dd>
          <dt className="text-muted-foreground print:text-neutral-600">Currency</dt>
          <dd className="text-right" data-testid="document-currency">
            {invoice.currency}
          </dd>
        </dl>
      </div>

      {invoice.items.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground" data-testid="document-no-lines">
          This draft has no lines yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm" data-testid="document-lines">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground print:text-neutral-600">
                <th scope="col" className="py-2 pr-3 font-medium">
                  Description
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Quantity
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Unit price
                </th>
                <th scope="col" className="py-2 pl-3 text-right font-medium">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {invoice.items.map((item) => (
                <tr key={item.position} className="border-b align-top" data-testid="document-line">
                  <td className="py-2 pr-3 break-words">{item.description}</td>
                  <td className="px-3 py-2 text-right tabular">{item.quantity}</td>
                  <td className="px-3 py-2 text-right">
                    <Amount value={item.unitPrice} />
                  </td>
                  <td className="py-2 pl-3 text-right">
                    <Amount value={item.lineTotal} testId="line-total" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <dl className="ml-auto grid w-full max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm" data-testid="document-totals">
        <dt className="text-muted-foreground print:text-neutral-600">Subtotal</dt>
        <dd className="text-right">
          <Amount value={invoice.subtotal} testId="document-subtotal" />
        </dd>
        {invoice.discount.amount.replace(/[0.]/g, "") !== "" ? (
          <>
            <dt className="text-muted-foreground print:text-neutral-600">Discount</dt>
            <dd className="text-right" data-testid="document-discount">
              − <Amount value={invoice.discount} />
            </dd>
          </>
        ) : null}
        {invoice.taxRate !== null ? (
          <>
            <dt className="text-muted-foreground print:text-neutral-600">Tax ({invoice.taxRate}%)</dt>
            <dd className="text-right">
              <Amount value={invoice.tax} testId="document-tax" />
            </dd>
          </>
        ) : null}
        <dt className="border-t pt-1 font-semibold">Total</dt>
        <dd className="border-t pt-1 text-right font-semibold">
          <Amount value={invoice.total} testId="document-total" />
        </dd>
        {isDraft || isVoid ? null : (
          <>
            <dt className="text-muted-foreground print:text-neutral-600">Payments recorded</dt>
            <dd className="text-right">
              <Amount value={invoice.amountPaid} testId="document-paid" />
            </dd>
            <dt className="font-semibold">Balance outstanding</dt>
            <dd className="text-right font-semibold">
              <Amount value={outstanding} testId="document-outstanding" />
            </dd>
          </>
        )}
      </dl>

      {!isDraft && !isVoid && activePayments.length > 0 ? (
        <section aria-label="Payments recorded" data-testid="document-payments">
          <h3 className="text-xs font-medium text-muted-foreground print:text-neutral-600">Payments recorded</h3>
          <ul className="mt-1 space-y-0.5 text-sm">
            {activePayments.map((payment) => (
              <li key={payment.id} className="flex flex-wrap justify-between gap-x-4">
                <span>
                  {formatDay(payment.paidOn)} · {paymentMethodLabels[payment.method]}
                  {payment.reference ? ` · Ref. ${payment.reference}` : ""}
                </span>
                <Amount value={payment.amount} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {invoice.notes ? (
        <section aria-label="Notes" data-testid="document-notes">
          <h3 className="text-xs font-medium text-muted-foreground print:text-neutral-600">Notes</h3>
          <p className="mt-1 text-sm whitespace-pre-wrap">{invoice.notes}</p>
        </section>
      ) : null}
    </article>
  );
}
