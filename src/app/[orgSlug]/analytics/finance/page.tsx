import type { Metadata } from "next";
import Link from "next/link";

import { CategoryBarChart, TimeSeriesChart } from "@/features/analytics/components/charts";
import { ChartCard, ComparisonNote, count, DataTable, ExportLink, Kpi, KpiGrid, RangeFilter } from "@/features/analytics/components/parts";
import { formatMoney, linkClass, withQuery } from "@/features/finance/components/display";
import { getFinanceAnalytics } from "@/server/analytics/finance";
import { describeRange, resolveRange } from "@/server/analytics/range";
import { todayUtc } from "@/server/finance/shared";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Financial analytics" };

export default async function FinanceAnalyticsPage({ params, searchParams }: PageProps<"/[orgSlug]/analytics/finance">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const range = resolveRange(await searchParams, todayUtc());
  const slug = context.organization.slug;
  const path = `/${slug}/analytics/finance`;
  const invoices = `/${slug}/finance/invoices`;
  const expenses = `/${slug}/finance/expenses`;
  const period = describeRange(range);

  // The service decides what the viewer gets: invoices only with finance access, and their own expenses otherwise.
  const report = await getFinanceAnalytics(context, range, { detail: true });
  const own = report.expenses === "own";
  const expenseList = (status: string) => withQuery(expenses, { scope: own ? undefined : "all", status });

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{report.invoices ? "Financial analytics" : "Your expenses"}</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground" data-testid="finance-scope">
            {report.invoices
              ? "Invoices, payments recorded by hand, and expenses. These are records entered in NEXUS, not bank balances; “invoiced” is not revenue under any accounting standard."
              : "Only the expenses you filed yourself. Invoices and the organization’s other finances are for owners, admins and managers."}
          </p>
        </div>
        {report.invoices ? <ExportLink slug={slug} report="finance" range={range} label="Export figures (CSV)" /> : null}
      </header>

      <RangeFilter path={path} range={range} />

      {report.currencies.length > 1 ? (
        <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground" data-testid="multi-currency-note">
          There are records in {report.currencies.length} currencies. Each has its own figures and charts below; amounts in different currencies are
          never added together, compared or converted.
        </p>
      ) : null}

      {report.currencies.map((row) => {
        const points = row.series?.points ?? [];
        const unit = row.series?.unit ?? "day";
        const flat = (keys: string[]) => points.every((point) => keys.every((key) => (point.values[key] ?? 0) === 0));
        return (
          <section key={row.currency} aria-labelledby={`currency-${row.currency}`} className="space-y-4" data-testid="finance-currency" data-currency={row.currency}>
            <h2 id={`currency-${row.currency}`} className="text-base font-semibold">
              {row.currency}
            </h2>

            <KpiGrid label={`Figures in ${row.currency}`}>
              {row.invoiced ? (
                <Kpi label="Invoiced" value={formatMoney(row.invoiced.current)} basis={`${count(row.invoiced.count)} issued, by issue date, ${period}`} href={invoices} testId="kpi-invoiced">
                  <ComparisonNote comparison={row.invoiced.comparison} range={range} />
                </Kpi>
              ) : null}
              {row.payments ? (
                <Kpi label="Payments recorded" value={formatMoney(row.payments.current)} basis={`${count(row.payments.count)} entered by hand, by payment date, ${period}`} href={invoices} testId="kpi-payments">
                  <ComparisonNote comparison={row.payments.comparison} range={range} />
                </Kpi>
              ) : null}
              {row.outstanding ? (
                <Kpi
                  label="Outstanding on invoices"
                  value={formatMoney(row.outstanding.amount)}
                  basis={`As of today · ${count(row.outstanding.count)} not fully paid`}
                  href={`${invoices}?view=OUTSTANDING`}
                  testId="kpi-outstanding"
                />
              ) : null}
              {row.overdue ? (
                <Kpi label="Of which overdue" value={formatMoney(row.overdue.amount)} basis={`As of today · ${count(row.overdue.count)} past due date`} href={`${invoices}?view=OVERDUE`} testId="kpi-overdue" />
              ) : null}
              <Kpi
                label={own ? "Expenses you submitted" : "Expenses submitted"}
                value={formatMoney(row.expensesSubmitted.current)}
                basis={`${count(row.expensesSubmitted.count)} by submission time, ${period}`}
                href={expenseList("")}
                testId="kpi-expenses-submitted"
              >
                <ComparisonNote comparison={row.expensesSubmitted.comparison} range={range} />
              </Kpi>
              <Kpi
                label={own ? "Of yours, approved" : "Expenses approved"}
                value={formatMoney(row.expensesApproved.current)}
                basis={`${count(row.expensesApproved.count)} by review time, ${period} · approved or since paid`}
                href={expenseList("APPROVED")}
                testId="kpi-expenses-approved"
              >
                <ComparisonNote comparison={row.expensesApproved.comparison} range={range} />
              </Kpi>
              <Kpi
                label={own ? "Of yours, paid" : "Expenses paid"}
                value={formatMoney(row.expensesPaid.current)}
                basis={`${count(row.expensesPaid.count)} by the time marked paid, ${period}`}
                href={expenseList("PAID")}
                testId="kpi-expenses-paid"
              >
                <ComparisonNote comparison={row.expensesPaid.comparison} range={range} />
              </Kpi>
            </KpiGrid>

            {row.invoiced ? (
              <ChartCard
                testId={`finance-invoice-series-${row.currency}`}
                title={`Invoiced and payments recorded, ${row.currency}`}
                definition={`Invoiced: issued invoices that are not void, by issue date. Payments: by payment date, reversed payments left out. ${period}, one point per ${unit}.`}
                empty={flat(["invoiced", "payments"])}
                emptyText={`Nothing was invoiced or recorded as paid in ${row.currency} in this period.`}
                chart={
                  <TimeSeriesChart
                    label={`Invoiced and payments recorded in ${row.currency} per ${unit}, ${period}`}
                    points={points}
                    wholeNumbers={false}
                    series={[
                      { key: "invoiced", label: "Invoiced" },
                      { key: "payments", label: "Payments recorded" },
                    ]}
                  />
                }
                table={
                  <DataTable
                    testId={`finance-invoice-series-table-${row.currency}`}
                    caption={`Invoiced and payments recorded in ${row.currency} per period`}
                    columns={[{ label: "Period starting" }, { label: "Invoiced", numeric: true }, { label: "Payments recorded", numeric: true }]}
                    rows={points.map((point) => [point.label, point.display.invoiced ?? "", point.display.payments ?? ""])}
                  />
                }
              />
            ) : null}

            <div className="grid gap-4 lg:grid-cols-2">
              <ChartCard
                testId={`finance-expense-series-${row.currency}`}
                title={`${own ? "Your expenses" : "Expenses"} submitted and paid, ${row.currency}`}
                definition={`Submitted: by submission time. Paid: by the time marked paid. ${period}, one point per ${unit}.`}
                empty={flat(["expensesSubmitted", "expensesPaid"])}
                emptyText={`No expenses in ${row.currency} were submitted or paid in this period.`}
                chart={
                  <TimeSeriesChart
                    label={`Expenses submitted and paid in ${row.currency} per ${unit}, ${period}`}
                    points={points}
                    wholeNumbers={false}
                    series={[
                      { key: "expensesSubmitted", label: "Submitted" },
                      { key: "expensesPaid", label: "Paid" },
                    ]}
                  />
                }
                table={
                  <DataTable
                    testId={`finance-expense-series-table-${row.currency}`}
                    caption={`Expenses submitted and paid in ${row.currency} per period`}
                    columns={[{ label: "Period starting" }, { label: "Submitted", numeric: true }, { label: "Paid", numeric: true }]}
                    rows={points.map((point) => [point.label, point.display.expensesSubmitted ?? "", point.display.expensesPaid ?? ""])}
                  />
                }
              />

              {row.invoiceStatus ? (
                <ChartCard
                  testId={`finance-invoice-status-${row.currency}`}
                  title={`Invoices by status, ${row.currency}`}
                  definition="As of today, every invoice in this currency, drafts and void ones included. Overdue is not a status: it is counted above."
                  empty={row.invoiceStatus.every((status) => status.count === 0)}
                  emptyText={`There are no invoices in ${row.currency}.`}
                  tableOpen
                  chart={
                    <CategoryBarChart
                      label={`Number of ${row.currency} invoices in each status`}
                      unit="Invoices"
                      data={row.invoiceStatus.map((status) => ({ key: status.status, label: status.label, value: status.count, href: `${invoices}?view=${status.status}` }))}
                    />
                  }
                  table={
                    <DataTable
                      testId={`finance-invoice-status-table-${row.currency}`}
                      caption={`Invoices in ${row.currency} by status`}
                      columns={[{ label: "Status" }, { label: "Invoices", numeric: true }]}
                      rows={row.invoiceStatus.map((status) => [
                        <Link key={status.status} href={`${invoices}?view=${status.status}`} className={linkClass}>
                          {status.label}
                        </Link>,
                        count(status.count),
                      ])}
                    />
                  }
                />
              ) : null}
            </div>
          </section>
        );
      })}

      <p className="max-w-3xl text-xs text-muted-foreground">
        The lists these figures link to are not filtered by currency or period, which they do not support yet. NEXUS is not accounting software and
        produces no tax or statutory reports.
      </p>
    </div>
  );
}
