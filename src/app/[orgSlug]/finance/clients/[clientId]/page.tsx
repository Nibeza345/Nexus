import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Notice } from "@/features/auth/components/auth-card";
import { archiveClientAction, restoreClientAction } from "@/features/finance/actions";
import { ActionButton } from "@/features/finance/components/action-button";
import { ClientForm } from "@/features/finance/components/client-form";
import { Amount, formatDay, InvoiceStatusBadge, linkClass, PageNotice, withQuery } from "@/features/finance/components/display";
import { EmptyState, orNotFound } from "@/features/projects/components/states";
import { getClient } from "@/server/finance/clients";
import { listInvoices } from "@/server/finance/invoices";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Client" };

export default async function ClientPage({ params, searchParams }: PageProps<"/[orgSlug]/finance/clients/[clientId]">) {
  const { orgSlug, clientId } = await params;
  const context = await requireTenant(orgSlug);
  // Not found covers a client that does not exist, one in another organization, and a viewer without access to finance.
  const client = await orNotFound(getClient(context, clientId));
  const query = await searchParams;
  const slug = context.organization.slug;
  const base = `/${slug}/finance`;
  // The first page of this client's invoices; the full list is one link away.
  const invoices = await listInvoices(context, { clientId: client.id });
  const fields = { orgSlug: slug, clientId: client.id };

  return (
    <div className="space-y-8">
      <PageNotice value={query.notice} />

      <header className="space-y-3">
        <Link href={`${base}/clients`} className={`text-sm ${linkClass}`}>
          ← Clients
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
          <span className="break-words">{client.name}</span>
          {client.archived ? (
            <Badge variant="outline" className="text-muted-foreground" data-testid="client-archived-badge">
              Archived
            </Badge>
          ) : null}
        </h1>
        {client.archived ? (
          <Notice tone="warning">This client is archived. Their invoices are kept as they are; no new invoice can be made out to them.</Notice>
        ) : null}
      </header>

      <dl className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2" data-testid="client-details">
        {[
          ["Company", client.companyName],
          ["Email", client.email],
          ["Phone", client.phone],
          ["Billing address", client.billingAddress],
        ].map(([label, value]) => (
          <div key={label} className="bg-card p-4">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-sm break-words whitespace-pre-wrap">{value ?? <span className="text-muted-foreground">Not given</span>}</dd>
          </div>
        ))}
        {client.notes ? (
          <div className="bg-card p-4 sm:col-span-2">
            <dt className="text-xs text-muted-foreground">Internal notes</dt>
            <dd className="mt-1 text-sm break-words whitespace-pre-wrap">{client.notes}</dd>
          </div>
        ) : null}
      </dl>

      <section aria-labelledby="client-invoices-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="client-invoices-heading" className="text-base font-semibold">
            Invoices
          </h2>
          {can(context.role, "invoices:manage") && !client.archived ? (
            <Link href={withQuery(`${base}/invoices/new`, { client: client.id })} className={buttonVariants({ variant: "outline" })}>
              New invoice for this client
            </Link>
          ) : null}
        </div>
        {invoices.items.length === 0 ? (
          <EmptyState title="No invoices for this client yet." testId="client-no-invoices" />
        ) : (
          <>
            <ul className="divide-y rounded-xl border bg-card" data-testid="client-invoice-list">
              {invoices.items.map((invoice) => (
                <li key={invoice.id}>
                  <Link
                    href={`${base}/invoices/${invoice.id}`}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <span className="min-w-0 flex-1 basis-40 text-sm font-medium">{invoice.number ?? "Draft (no number yet)"}</span>
                    <InvoiceStatusBadge status={invoice.status} overdue={invoice.overdue} />
                    <span className="text-xs text-muted-foreground">Due {formatDay(invoice.dueDate)}</span>
                    <Amount value={invoice.total} className="text-sm font-medium" />
                  </Link>
                </li>
              ))}
            </ul>
            {invoices.total > invoices.items.length ? (
              <p className="text-sm text-muted-foreground">
                Showing the latest {invoices.items.length} of {invoices.total}.{" "}
                <Link href={withQuery(`${base}/invoices`, { client: client.id })} className={linkClass}>
                  See all of this client’s invoices
                </Link>
                .
              </p>
            ) : null}
          </>
        )}
      </section>

      {client.canManage ? (
        <>
          {client.archived ? null : (
            <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="edit-client-heading">
              <h2 id="edit-client-heading" className="mb-1 text-base font-semibold">
                Edit client
              </h2>
              <p className="mb-4 text-sm text-muted-foreground">
                Changes apply to drafts and future invoices. Invoices already issued keep the details they were issued with.
              </p>
              <ClientForm orgSlug={slug} client={client} />
            </section>
          )}
          <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="archive-client-heading">
            <h2 id="archive-client-heading" className="text-base font-semibold">
              {client.archived ? "Restore" : "Archive"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {client.archived
                ? "Restoring makes the client available for new invoices again."
                : "A client is never deleted. Archiving hides them from pickers and stops new invoices; every existing invoice stays as it is."}
            </p>
            {client.archived ? (
              <ActionButton action={restoreClientAction} fields={fields} label="Restore client" testId="restore-client" />
            ) : (
              <ActionButton
                action={archiveClientAction}
                fields={fields}
                label="Archive client"
                variant="destructive"
                confirm={{ label: "Confirm archive" }}
                testId="archive-client"
              />
            )}
          </section>
        </>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="client-read-only">
          Clients are managed by owners and admins.
        </p>
      )}
    </div>
  );
}
