import type { Metadata } from "next";
import Link from "next/link";

import { linkClass } from "@/features/finance/components/display";
import { InvoiceForm } from "@/features/finance/components/invoice-forms";
import { orNotFound, PermissionDenied } from "@/features/projects/components/states";
import { listClientOptions } from "@/server/finance/clients";
import { getInvoice } from "@/server/finance/invoices";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Edit invoice" };

export default async function EditInvoicePage({ params }: PageProps<"/[orgSlug]/finance/invoices/[invoiceId]/edit">) {
  const { orgSlug, invoiceId } = await params;
  const context = await requireTenant(orgSlug);
  const invoice = await orNotFound(getInvoice(context, invoiceId));
  const slug = context.organization.slug;
  const back = `/${slug}/finance/invoices/${invoice.id}`;

  if (!invoice.actions.edit) {
    return (
      <PermissionDenied title="This invoice cannot be edited" backHref={back} backLabel="Back to the invoice">
        {invoice.canManage
          ? "Only drafts can be edited. To correct an issued invoice, void it and issue a new one."
          : "Invoices are edited by owners and admins, while they are drafts."}
      </PermissionDenied>
    );
  }

  const options = await listClientOptions(context);
  const clients = options.map((client) => ({ id: client.id, label: client.companyName ? `${client.name} (${client.companyName})` : client.name }));
  // A draft made out to a client who has since been archived still shows that client, so the form says what is stored.
  if (!clients.some((client) => client.id === invoice.clientId)) {
    clients.unshift({ id: invoice.clientId, label: `${invoice.clientName} (archived: choose another to save)` });
  }
  const zero = invoice.discount.amount.replace(/[0.]/g, "") === "";

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <Link href={back} className={`text-sm ${linkClass}`}>
          ← Back to the draft
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Edit draft invoice</h1>
      </header>
      <section className="rounded-xl border bg-card p-4 sm:p-5">
        <InvoiceForm
          orgSlug={slug}
          currency={invoice.currency}
          clients={clients}
          today={new Date().toISOString().slice(0, 10)}
          invoice={{
            id: invoice.id,
            clientId: invoice.clientId,
            issueDate: invoice.issueDate,
            dueDate: invoice.dueDate,
            discount: zero ? "" : invoice.discount.amount,
            taxRate: invoice.taxRate,
            notes: invoice.notes,
            items: invoice.items.map((item) => ({ description: item.description, quantity: item.quantity, unitPrice: item.unitPrice.amount })),
          }}
        />
      </section>
    </div>
  );
}
