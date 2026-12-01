import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Amount, formatDay, InvoiceStatusBadge, PageNotice, pageNumber, Pagination, withQuery } from "@/features/finance/components/display";
import { EmptyState, oneOf, PermissionDenied, queryText } from "@/features/projects/components/states";
import { listClientOptions } from "@/server/finance/clients";
import { INVOICE_SORTS, INVOICE_VIEWS, listInvoices, type InvoiceView } from "@/server/finance/invoices";
import { isUuid } from "@/server/projects/access";
import { invoiceStatusLabels } from "@/server/rbac/finance";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Invoices" };

const viewLabels: Record<InvoiceView, string> = {
  ...invoiceStatusLabels,
  OUTSTANDING: "Outstanding (not fully paid)",
  OVERDUE: "Overdue",
};
const sortLabels = { newest: "Newest first", oldest: "Oldest first", due: "Due date, earliest first" } as const;

export default async function InvoicesPage({ params, searchParams }: PageProps<"/[orgSlug]/finance/invoices">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const base = `/${slug}/finance/invoices`;

  if (!can(context.role, "finance:view")) {
    return (
      <PermissionDenied title="Invoices are not available for your role" backHref={`/${slug}/finance/expenses`} backLabel="Go to my expenses">
        Owners, admins and managers can see invoices.
      </PermissionDenied>
    );
  }

  // Every value from the URL is checked against a closed list or bounded before use.
  const query = await searchParams;
  const search = queryText(query.q);
  const view = oneOf(query.view, INVOICE_VIEWS);
  const clientParam = queryText(query.client);
  const clientId = isUuid(clientParam) ? clientParam : undefined;
  const sort = oneOf(query.sort, INVOICE_SORTS) ?? "newest";

  const [invoices, clients] = await Promise.all([
    listInvoices(context, { search, view, clientId, sort, page: pageNumber(queryText(query.page)) }),
    listClientOptions(context),
  ]);
  const canManage = can(context.role, "invoices:manage");
  const filtered = Boolean(search || view || clientId || sort !== "newest");
  const first = (invoices.page - 1) * invoices.pageSize + 1;

  return (
    <div className="space-y-6">
      <PageNotice value={query.notice} />
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Invoices</h1>
          <p className="mt-1 text-sm text-muted-foreground">Drafts can be changed. An issued invoice is fixed: to correct one, void it and issue another.</p>
        </div>
        {canManage ? (
          <Link href={`${base}/new`} className={buttonVariants()} data-testid="new-invoice-link">
            New invoice
          </Link>
        ) : null}
      </header>

      <form
        key={[search, view, clientId, sort].join("|")}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter invoices"
      >
        <div className="min-w-44 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search by number or client
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search invoices" maxLength={100} />
        </div>
        <div className="space-y-1">
          <label htmlFor="view" className="text-xs text-muted-foreground">
            Status
          </label>
          <NativeSelect id="view" name="view" defaultValue={view ?? ""} className="w-auto">
            <option value="">Any status</option>
            {INVOICE_VIEWS.map((value) => (
              <option key={value} value={value}>
                {viewLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="client" className="text-xs text-muted-foreground">
            Client
          </label>
          <NativeSelect id="client" name="client" defaultValue={clientId ?? ""} className="w-auto max-w-44">
            <option value="">Any client</option>
            {clients.map((client) => (
              <option key={client.id} value={client.id}>
                {client.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="sort" className="text-xs text-muted-foreground">
            Sort
          </label>
          <NativeSelect id="sort" name="sort" defaultValue={sort} className="w-auto">
            {INVOICE_SORTS.map((value) => (
              <option key={value} value={value}>
                {sortLabels[value]}
              </option>
            ))}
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

      {invoices.items.length === 0 ? (
        filtered ? (
          <EmptyState title="No invoices match these filters." testId="no-matching-invoices">
            Try a different search, or clear the filters.
          </EmptyState>
        ) : (
          <EmptyState title="No invoices yet." testId="no-invoices">
            {canManage ? "Create a client first, then a draft invoice for them." : "An owner or admin creates invoices. They will appear here."}
          </EmptyState>
        )
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="invoice-count" aria-live="polite">
            Showing {first}–{first + invoices.items.length - 1} of {invoices.total}
          </p>
          <ul className="divide-y rounded-xl border bg-card" data-testid="invoice-list">
            {invoices.items.map((invoice) => (
              <li key={invoice.id} data-testid="invoice-row">
                <Link
                  href={`${base}/${invoice.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span data-testid="invoice-number">{invoice.number ?? "Draft (no number yet)"}</span>
                      <InvoiceStatusBadge status={invoice.status} overdue={invoice.overdue} />
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {invoice.clientName} · Due {formatDay(invoice.dueDate)}
                    </p>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 text-right text-xs">
                    <div>
                      <dt className="text-muted-foreground">Total</dt>
                      <dd>
                        <Amount value={invoice.total} className="text-sm font-medium" />
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Outstanding</dt>
                      <dd>
                        <Amount value={invoice.outstanding} className="text-sm font-medium" />
                      </dd>
                    </div>
                  </dl>
                </Link>
              </li>
            ))}
          </ul>
          <Pagination
            page={invoices.page}
            pageCount={invoices.pageCount}
            href={(page) => withQuery(base, { q: search, view, client: clientId, sort: sort !== "newest" && sort, page: page > 1 && page })}
            testId="invoice-pagination"
          />
        </>
      )}
    </div>
  );
}
