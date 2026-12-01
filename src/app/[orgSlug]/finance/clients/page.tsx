import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ClientForm } from "@/features/finance/components/client-form";
import { PageNotice, pageNumber, Pagination, withQuery } from "@/features/finance/components/display";
import { EmptyState, oneOf, PermissionDenied, queryText } from "@/features/projects/components/states";
import { listClients } from "@/server/finance/clients";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Clients" };

export default async function ClientsPage({ params, searchParams }: PageProps<"/[orgSlug]/finance/clients">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const base = `/${slug}/finance/clients`;

  if (!can(context.role, "finance:view")) {
    return (
      <PermissionDenied title="Clients are not available for your role" backHref={`/${slug}/finance/expenses`} backLabel="Go to my expenses">
        Owners, admins and managers can see clients and invoices.
      </PermissionDenied>
    );
  }

  const query = await searchParams;
  const search = queryText(query.q);
  const archived = oneOf(query.show, ["archived"] as const) === "archived";
  const clients = await listClients(context, { search, archived, page: pageNumber(queryText(query.page)) });
  const canManage = can(context.role, "clients:manage");
  const filtered = Boolean(search || archived);
  const first = (clients.page - 1) * clients.pageSize + 1;

  return (
    <div className="space-y-6">
      <PageNotice value={query.notice} />
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Clients</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {archived ? "Archived clients. They keep their invoices but take no new ones." : "The people and businesses this organization invoices."}
        </p>
      </header>

      <form key={[search, archived].join("|")} method="get" action={base} className="flex flex-wrap items-end gap-2" role="search" aria-label="Filter clients">
        <div className="min-w-44 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search by name, company or email
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search clients" maxLength={100} />
        </div>
        <div className="space-y-1">
          <label htmlFor="show" className="text-xs text-muted-foreground">
            Show
          </label>
          <NativeSelect id="show" name="show" defaultValue={archived ? "archived" : ""} className="w-auto">
            <option value="">Current clients</option>
            <option value="archived">Archived clients</option>
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline">
          Apply
        </Button>
        {filtered ? (
          <Link href={base} className={buttonVariants({ variant: "ghost" })}>
            Clear
          </Link>
        ) : null}
      </form>

      {clients.items.length === 0 ? (
        filtered ? (
          <EmptyState title="No clients match." testId="no-matching-clients">
            Try a different search, or switch between current and archived clients.
          </EmptyState>
        ) : (
          <EmptyState title="No clients yet." testId="no-clients">
            {canManage ? "Add the first one below. An invoice is always made out to a client." : "An owner or admin adds clients. They will appear here."}
          </EmptyState>
        )
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="client-count" aria-live="polite">
            Showing {first}–{first + clients.items.length - 1} of {clients.total}
          </p>
          <ul className="divide-y rounded-xl border bg-card" data-testid="client-list">
            {clients.items.map((client) => (
              <li key={client.id} data-testid="client-row">
                <Link
                  href={`${base}/${client.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span className="truncate">{client.name}</span>
                      {client.archived ? (
                        <Badge variant="outline" className="text-muted-foreground">
                          Archived
                        </Badge>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{[client.companyName, client.email].filter(Boolean).join(" · ") || "No contact details"}</p>
                  </div>
                  <p className="text-xs text-muted-foreground tabular">
                    {client.invoiceCount} {client.invoiceCount === 1 ? "invoice" : "invoices"}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
          <Pagination
            page={clients.page}
            pageCount={clients.pageCount}
            href={(page) => withQuery(base, { q: search, show: archived && "archived", page: page > 1 && page })}
            testId="client-pagination"
          />
        </>
      )}

      {canManage ? (
        <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="new-client-heading">
          <h2 id="new-client-heading" className="mb-4 text-base font-semibold">
            New client
          </h2>
          <ClientForm orgSlug={slug} />
        </section>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="clients-read-only">
          Clients are managed by owners and admins.
        </p>
      )}
    </div>
  );
}
