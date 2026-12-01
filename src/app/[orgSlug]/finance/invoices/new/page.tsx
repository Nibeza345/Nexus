import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { linkClass } from "@/features/finance/components/display";
import { InvoiceForm } from "@/features/finance/components/invoice-forms";
import { EmptyState, PermissionDenied, queryText } from "@/features/projects/components/states";
import { listClientOptions } from "@/server/finance/clients";
import { isSupportedCurrency } from "@/server/finance/money";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "New invoice" };

export default async function NewInvoicePage({ params, searchParams }: PageProps<"/[orgSlug]/finance/invoices/new">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const base = `/${slug}/finance`;

  if (!can(context.role, "invoices:manage")) {
    const canView = can(context.role, "finance:view");
    return (
      <PermissionDenied
        title="You cannot create invoices"
        backHref={canView ? `${base}/invoices` : `${base}/expenses`}
        backLabel={canView ? "Back to invoices" : "Go to my expenses"}
      >
        Invoices are created by owners and admins.
      </PermissionDenied>
    );
  }

  const query = await searchParams;
  const clients = await listClientOptions(context);
  const currency = context.organization.currency;
  const requested = queryText(query.client);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <Link href={`${base}/invoices`} className={`text-sm ${linkClass}`}>
          ← Invoices
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">New invoice</h1>
      </header>

      {!isSupportedCurrency(currency) ? (
        <EmptyState
          title={`Invoices cannot be created in ${currency}.`}
          testId="unsupported-currency"
          action={
            <Link href={`/${slug}/settings`} className={buttonVariants({ variant: "outline" })}>
              Organization settings
            </Link>
          }
        >
          NEXUS handles a fixed list of currencies exactly, and this one is not on it. Choose a supported currency in the
          organization settings.
        </EmptyState>
      ) : clients.length === 0 ? (
        <EmptyState
          title="Add a client first."
          testId="no-clients-for-invoice"
          action={
            <Link href={`${base}/clients`} className={buttonVariants({ variant: "outline" })}>
              Go to clients
            </Link>
          }
        >
          An invoice is always made out to a client.
        </EmptyState>
      ) : (
        <section className="rounded-xl border bg-card p-4 sm:p-5">
          <InvoiceForm
            orgSlug={slug}
            currency={currency}
            clients={clients.map((client) => ({ id: client.id, label: client.companyName ? `${client.name} (${client.companyName})` : client.name }))}
            defaultClientId={clients.some((client) => client.id === requested) ? requested : undefined}
            today={today}
          />
        </section>
      )}
    </div>
  );
}
