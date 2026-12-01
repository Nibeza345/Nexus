import type { Metadata } from "next";
import Link from "next/link";

import { linkClass } from "@/features/finance/components/display";
import { InvoiceDocument } from "@/features/finance/components/invoice-document";
import { PrintButton } from "@/features/finance/components/invoice-forms";
import { orNotFound } from "@/features/projects/components/states";
import { getInvoice } from "@/server/finance/invoices";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Print invoice" };

/**
 * The invoice laid out for paper. Printing, or "Save as PDF" in the browser's
 * print dialog, produces the document; the application chrome and the
 * controls on this page are hidden from the printed output.
 *
 * It is an ordinary page of the organization: the same session, membership
 * and permission checks as the invoice page, through the same `getInvoice`,
 * and the same real 404 from the proxy for anyone who may not see it. There
 * is no separate export endpoint to protect.
 */
export default async function PrintInvoicePage({ params }: PageProps<"/[orgSlug]/finance/invoices/[invoiceId]/print">) {
  const { orgSlug, invoiceId } = await params;
  const context = await requireTenant(orgSlug);
  const invoice = await orNotFound(getInvoice(context, invoiceId));
  const back = `/${context.organization.slug}/finance/invoices/${invoice.id}`;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="space-y-1">
          <Link href={back} className={`text-sm ${linkClass}`}>
            ← Back to the invoice
          </Link>
          <h1 className="text-lg font-semibold tracking-tight">Print view</h1>
        </div>
        <PrintButton />
      </div>
      {invoice.status === "DRAFT" ? (
        <p className="text-sm text-muted-foreground print:hidden" data-testid="print-draft-note">
          This is a draft. It prints marked as a draft, without a number.
        </p>
      ) : null}
      <InvoiceDocument invoice={invoice} organizationName={context.organization.name} />
    </div>
  );
}
