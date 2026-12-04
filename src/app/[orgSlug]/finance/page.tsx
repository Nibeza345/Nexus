import type { Metadata } from "next";
import Link from "next/link";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Amount, formatDay, linkClass, withQuery, type MoneyValue } from "@/features/finance/components/display";
import { PermissionDenied, queryText } from "@/features/projects/components/states";
import { defaultPeriod, getFinancialOverview, resolvePeriod } from "@/server/finance/overview";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Finance" };

function Figure({
  label,
  value,
  count,
  noun,
  basis,
  href,
  testId,
}: {
  label: string;
  value: MoneyValue;
  count: number;
  noun: [string, string];
  /** What the figure covers, in words: a period, or "as of" a day. */
  basis: string;
  href: string;
  testId: string;
}) {
  return (
    <div className="bg-card p-4" data-testid={testId}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1">
        <Amount value={value} className="text-lg font-semibold" testId={`${testId}-amount`} />
        <p className="mt-1 text-xs text-muted-foreground">
          <Link href={href} className={linkClass}>
            {count} {count === 1 ? noun[0] : noun[1]}
          </Link>
          {" · "}
          {basis}
        </p>
      </dd>
    </div>
  );
}

export default async function FinanceOverviewPage({ params, searchParams }: PageProps<"/[orgSlug]/finance">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const base = `/${slug}/finance`;

  if (!can(context.role, "finance:view")) {
    return (
      <PermissionDenied title="The financial overview is not available for your role" backHref={`${base}/expenses`} backLabel="Go to my expenses">
        Owners, admins and managers can see invoices, clients and the overview. You can file and follow your own expenses.
      </PermissionDenied>
    );
  }

  const query = await searchParams;
  const period = resolvePeriod(queryText(query.from) || undefined, queryText(query.to) || undefined);
  const overview = await getFinancialOverview(context, period);
  const fallback = defaultPeriod();
  const custom = period.from !== fallback.from || period.to !== fallback.to;
  const inPeriod = `${formatDay(overview.from)} to ${formatDay(overview.to)}`;
  const asOf = `as of ${formatDay(overview.asOf)}`;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Financial overview</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Totals of the invoices, payments and expenses recorded in {context.organization.name}. Payments and paid expenses are
          entered by hand: these figures are not bank balances, and nothing here is checked against a bank.
        </p>
      </header>

      <form
        key={`${period.from}|${period.to}`}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Choose a period"
      >
        <div className="space-y-1">
          <label htmlFor="from" className="text-xs text-muted-foreground">
            From
          </label>
          <Input id="from" name="from" type="date" defaultValue={period.from} className="w-auto" />
        </div>
        <div className="space-y-1">
          <label htmlFor="to" className="text-xs text-muted-foreground">
            To
          </label>
          <Input id="to" name="to" type="date" defaultValue={period.to} className="w-auto" />
        </div>
        <Button type="submit" variant="outline">
          Apply
        </Button>
        {custom ? (
          <Link href={base} className={buttonVariants({ variant: "ghost" })}>
            This year to date
          </Link>
        ) : null}
      </form>
      <p className="text-sm text-muted-foreground" data-testid="overview-period" aria-live="polite">
        Period: {inPeriod} (UTC days). Outstanding, overdue and awaiting-approval figures are {asOf}, whatever the period.
      </p>

      {overview.currencies.length > 1 ? (
        <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground" data-testid="multi-currency-note">
          This organization has records in {overview.currencies.length} currencies. Each is totalled separately; amounts in
          different currencies are never added together or converted.
        </p>
      ) : null}

      {overview.currencies.map((row) => (
        <section key={row.currency} aria-labelledby={`currency-${row.currency}`} className="space-y-3" data-testid="currency-overview" data-currency={row.currency}>
          <h2 id={`currency-${row.currency}`} className="text-base font-semibold">
            {row.currency}
          </h2>
          {/* Seven figures: the last spans two columns so no empty cell shows the grid's own colour. */}
          <dl className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 sm:[&>*:last-child]:col-span-2 lg:grid-cols-4">
            <Figure
              label="Invoiced"
              value={row.invoiced}
              count={row.invoicedCount}
              noun={["invoice issued", "invoices issued"]}
              basis={inPeriod}
              href={`${base}/invoices`}
              testId="metric-invoiced"
            />
            <Figure
              label="Payments recorded"
              value={row.paymentsRecorded}
              count={row.paymentCount}
              noun={["payment entered by hand", "payments entered by hand"]}
              basis={inPeriod}
              href={`${base}/invoices`}
              testId="metric-payments"
            />
            <Figure
              label="Outstanding on invoices"
              value={row.outstanding}
              count={row.outstandingCount}
              noun={["invoice not fully paid", "invoices not fully paid"]}
              basis={asOf}
              href={withQuery(`${base}/invoices`, { view: "OUTSTANDING" })}
              testId="metric-outstanding"
            />
            <Figure
              label="Of which overdue"
              value={row.overdue}
              count={row.overdueCount}
              noun={["invoice past its due date", "invoices past their due date"]}
              basis={asOf}
              href={withQuery(`${base}/invoices`, { view: "OVERDUE" })}
              testId="metric-overdue"
            />
            <Figure
              label="Expenses approved, not yet paid"
              value={row.approvedExpenses}
              count={row.approvedExpenseCount}
              noun={["expense", "expenses"]}
              basis={`dated ${inPeriod}`}
              href={withQuery(`${base}/expenses`, { scope: "all", status: "APPROVED" })}
              testId="metric-approved-expenses"
            />
            <Figure
              label="Expenses marked paid"
              value={row.paidExpenses}
              count={row.paidExpenseCount}
              noun={["expense", "expenses"]}
              basis={`marked paid ${inPeriod}`}
              href={withQuery(`${base}/expenses`, { scope: "all", status: "PAID" })}
              testId="metric-paid-expenses"
            />
            <Figure
              label="Expenses awaiting approval"
              value={row.pendingExpenses}
              count={row.pendingExpenseCount}
              noun={["expense", "expenses"]}
              basis={asOf}
              href={withQuery(`${base}/expenses`, { scope: "all", status: "SUBMITTED" })}
              testId="metric-pending-expenses"
            />
          </dl>
        </section>
      ))}

      <p className="max-w-3xl text-xs text-muted-foreground">
        “Invoiced” is the total of invoices issued in the period, void ones excluded; it is not revenue under any accounting
        standard. NEXUS is not accounting software and does not produce tax or statutory reports.
      </p>
    </div>
  );
}
