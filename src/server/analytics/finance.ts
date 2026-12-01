import "server-only";

import { db } from "@/server/db/client";
import { forbidden } from "@/server/errors";
import { displayMoney, exponentOf, fromStored, isSupportedCurrency } from "@/server/finance/money";
import { minor, money, type Money } from "@/server/finance/shared";
import { INVOICE_STATUSES, invoiceStatusLabels, type InvoiceStatus } from "@/server/rbac/finance";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { analyticsAccess } from "./access";
import { compare, type Comparison } from "./compare";
import { csvRow, trusted } from "./csv";
import { bucketLabel, bucketsBetween, bucketUnit, dayBounds, instantBounds, startOfDay, type BucketUnit, type ReportRange } from "./range";

/**
 * Financial analytics, on the finance module's own terms.
 *
 * Access is the finance module's: invoices, payments and balances need
 * `finance:view`; expenses are everyone's with `expenses:view_all` and
 * otherwise only the viewer's own, exactly as the expense list behaves. An
 * employee therefore gets their own expenses and nothing about invoices.
 *
 * Currencies are never added together, compared with each other or
 * converted. Every figure, comparison and chart is per currency; a period
 * with records in three currencies produces three independent sets.
 *
 * What each figure is, and the date it is counted by:
 *
 *   Invoiced             totals of invoices that have been issued and are not
 *                        void (ISSUED, PARTIALLY_PAID, PAID), by ISSUE DATE.
 *                        Drafts are never counted.
 *   Payments recorded    payments entered by hand, by PAYMENT DATE. A
 *                        reversed payment is not counted, whenever it was
 *                        reversed.
 *   Outstanding          total minus paid on invoices not fully paid, AS OF
 *                        NOW, whatever the period.
 *   Overdue              the part of outstanding whose due date has passed.
 *   Expenses submitted   expenses that have been submitted (any status but
 *                        DRAFT), by the time they were SUBMITTED.
 *   Expenses approved    expenses now APPROVED or PAID, by the time they
 *                        were REVIEWED. A rejected expense is not counted.
 *   Expenses paid        expenses marked PAID, by the time they were MARKED
 *                        PAID.
 *
 * "Invoiced" is not revenue and "payments recorded" is not a bank balance:
 * the same caveats as the finance overview apply.
 *
 * Arithmetic is the finance module's: sums are computed by PostgreSQL on
 * NUMERIC columns and handled here as integer minor units. The `value`
 * numbers in a series exist only to position marks in a chart; every figure
 * that is read, compared or exported is the exact decimal string.
 */

export interface MoneyFlow {
  current: Money;
  count: number;
  /** Null when the range has no previous period. */
  previous: Money | null;
  comparison: Comparison | null;
}

export interface MoneySeriesPoint {
  bucket: string;
  label: string;
  /** Major units as a number, for chart geometry only. */
  values: Record<string, number>;
  /** The exact amounts, formatted with their currency code. */
  display: Record<string, string>;
  /** The exact amounts as decimal strings, for the export. */
  amounts: Record<string, string>;
}

export interface CurrencyFinance {
  currency: string;
  /** Present only with `finance:view`. */
  invoiced: MoneyFlow | null;
  payments: MoneyFlow | null;
  outstanding: { amount: Money; count: number } | null;
  overdue: { amount: Money; count: number } | null;
  invoiceStatus: { status: InvoiceStatus; label: string; count: number }[] | null;
  expensesSubmitted: MoneyFlow;
  expensesApproved: MoneyFlow;
  expensesPaid: MoneyFlow;
  series: { unit: BucketUnit; points: MoneySeriesPoint[] } | null;
}

export interface FinanceAnalytics {
  /** Whether invoice and payment figures are included. */
  invoices: boolean;
  /** Whose expenses the expense figures cover. */
  expenses: "all" | "own";
  currencies: CurrencyFinance[];
}

type Sum = { toFixed(decimals: number): string } | null;
type Group = { currency: string; _sum: Record<string, Sum>; _count: { _all: number } };
type Period = { from: string | null; to: string };

const issued: InvoiceStatus[] = ["ISSUED", "PARTIALLY_PAID", "PAID"];
const owed: InvoiceStatus[] = ["ISSUED", "PARTIALLY_PAID"];

const sumOf = (groups: Group[] | null, currency: string, field: string): bigint => {
  const value = groups?.find((group) => group.currency === currency)?._sum[field] ?? null;
  return value === null ? 0n : minor(value, currency);
};
const countOf = (groups: Group[] | null, currency: string): number => groups?.find((group) => group.currency === currency)?._count._all ?? 0;

function moneyFlow(current: Group[], previous: Group[] | null, currency: string, field: string): MoneyFlow {
  const now = sumOf(current, currency, field);
  const before = previous === null ? null : sumOf(previous, currency, field);
  return {
    current: money(now, currency),
    count: countOf(current, currency),
    previous: before === null ? null : money(before, currency),
    comparison: compare(now, before),
  };
}

type SeriesRow = { bucket: string; currency: string; total: string };

export async function getFinanceAnalytics(context: TenantContext, range: ReportRange, options: { detail?: boolean } = {}): Promise<FinanceAnalytics> {
  assertTenantContext(context);
  const access = analyticsAccess(context.role);
  const organizationId = context.organization.id;
  const self = context.membership.id;
  const own = access.expenses === "own";
  const expenseScope = { organizationId, ...(own ? { submittedByMemberId: self } : {}) };
  const today = startOfDay(range.today);

  const invoicedIn = (period: Period) =>
    db().invoice.groupBy({
      by: ["currency"],
      where: { organizationId, status: { in: issued }, issueDate: dayBounds(period) },
      _sum: { total: true },
      _count: { _all: true },
    });
  const paymentsIn = (period: Period) =>
    db().payment.groupBy({
      by: ["currency"],
      where: { organizationId, reversedAt: null, paidOn: dayBounds(period) },
      _sum: { amount: true },
      _count: { _all: true },
    });
  const submittedIn = (period: Period) =>
    db().expense.groupBy({
      by: ["currency"],
      where: { ...expenseScope, status: { not: "DRAFT" }, submittedAt: instantBounds(period) },
      _sum: { amount: true },
      _count: { _all: true },
    });
  const approvedIn = (period: Period) =>
    db().expense.groupBy({
      by: ["currency"],
      where: { ...expenseScope, status: { in: ["APPROVED", "PAID"] }, reviewedAt: instantBounds(period) },
      _sum: { amount: true },
      _count: { _all: true },
    });
  const paidIn = (period: Period) =>
    db().expense.groupBy({
      by: ["currency"],
      where: { ...expenseScope, status: "PAID", paidAt: instantBounds(period) },
      _sum: { amount: true },
      _count: { _all: true },
    });

  const previous = range.previous;
  const withInvoices = access.invoices;
  const none = Promise.resolve(null);

  const [invoiced, invoicedBefore, payments, paymentsBefore, outstanding, overdue, statuses] = await Promise.all([
    withInvoices ? invoicedIn(range) : none,
    withInvoices && previous ? invoicedIn(previous) : none,
    withInvoices ? paymentsIn(range) : none,
    withInvoices && previous ? paymentsIn(previous) : none,
    withInvoices
      ? db().invoice.groupBy({ by: ["currency"], where: { organizationId, status: { in: owed } }, _sum: { total: true, amountPaid: true }, _count: { _all: true } })
      : none,
    withInvoices
      ? db().invoice.groupBy({
          by: ["currency"],
          where: { organizationId, status: { in: owed }, dueDate: { lt: today } },
          _sum: { total: true, amountPaid: true },
          _count: { _all: true },
        })
      : none,
    withInvoices ? db().invoice.groupBy({ by: ["currency", "status"], where: { organizationId }, _count: { _all: true } }) : none,
  ]);
  const [submitted, submittedBefore, approved, approvedBefore, paid, paidBefore] = await Promise.all([
    submittedIn(range),
    previous ? submittedIn(previous) : none,
    approvedIn(range),
    previous ? approvedIn(previous) : none,
    paidIn(range),
    previous ? paidIn(previous) : none,
  ]);

  // Series, per currency and bucket. Each statement names its organization; every value is a bound parameter.
  let series: Record<string, SeriesRow[]> | null = null;
  const unit = bucketUnit(range);
  if (options.detail) {
    const days = dayBounds(range);
    const instants = instantBounds(range);
    const [invoicedRows, paymentRows, submittedRows, paidRows] = await Promise.all([
      withInvoices
        ? db().$queryRaw<SeriesRow[]>`
            SELECT to_char(date_trunc(${unit}, i.issue_date::timestamp), 'YYYY-MM-DD') AS bucket, i.currency, sum(i.total)::text AS total
              FROM invoices i
             WHERE i.organization_id = ${organizationId}::uuid
               AND i.status IN ('ISSUED', 'PARTIALLY_PAID', 'PAID')
               AND (${days.gte ?? null}::date IS NULL OR i.issue_date >= ${days.gte ?? null}::date)
               AND i.issue_date <= ${days.lte}::date
             GROUP BY 1, 2 ORDER BY 1`
        : Promise.resolve([] as SeriesRow[]),
      withInvoices
        ? db().$queryRaw<SeriesRow[]>`
            SELECT to_char(date_trunc(${unit}, p.paid_on::timestamp), 'YYYY-MM-DD') AS bucket, p.currency, sum(p.amount)::text AS total
              FROM payments p
             WHERE p.organization_id = ${organizationId}::uuid
               AND p.reversed_at IS NULL
               AND (${days.gte ?? null}::date IS NULL OR p.paid_on >= ${days.gte ?? null}::date)
               AND p.paid_on <= ${days.lte}::date
             GROUP BY 1, 2 ORDER BY 1`
        : Promise.resolve([] as SeriesRow[]),
      db().$queryRaw<SeriesRow[]>`
        SELECT to_char(date_trunc(${unit}, e.submitted_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, e.currency, sum(e.amount)::text AS total
          FROM expenses e
         WHERE e.organization_id = ${organizationId}::uuid
           AND (${!own}::boolean OR e.submitted_by_member_id = ${self}::uuid)
           AND e.status <> 'DRAFT' AND e.submitted_at IS NOT NULL
           AND (${instants.gte ?? null}::timestamptz IS NULL OR e.submitted_at >= ${instants.gte ?? null}::timestamptz)
           AND e.submitted_at < ${instants.lt}::timestamptz
         GROUP BY 1, 2 ORDER BY 1`,
      db().$queryRaw<SeriesRow[]>`
        SELECT to_char(date_trunc(${unit}, e.paid_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket, e.currency, sum(e.amount)::text AS total
          FROM expenses e
         WHERE e.organization_id = ${organizationId}::uuid
           AND (${!own}::boolean OR e.submitted_by_member_id = ${self}::uuid)
           AND e.status = 'PAID' AND e.paid_at IS NOT NULL
           AND (${instants.gte ?? null}::timestamptz IS NULL OR e.paid_at >= ${instants.gte ?? null}::timestamptz)
           AND e.paid_at < ${instants.lt}::timestamptz
         GROUP BY 1, 2 ORDER BY 1`,
    ]);
    series = {
      ...(withInvoices ? { invoiced: invoicedRows, payments: paymentRows } : {}),
      expensesSubmitted: submittedRows,
      expensesPaid: paidRows,
    };
  }

  // Every currency that has anything, in a stable order. Only currencies the money module handles exactly.
  const currencies = new Set<string>();
  for (const groups of [invoiced, invoicedBefore, payments, paymentsBefore, outstanding, overdue, statuses, submitted, submittedBefore, approved, approvedBefore, paid, paidBefore]) {
    for (const group of groups ?? []) if (isSupportedCurrency(group.currency)) currencies.add(group.currency);
  }
  for (const rows of Object.values(series ?? {})) for (const row of rows) if (isSupportedCurrency(row.currency)) currencies.add(row.currency);
  // Nothing at all yet: one row in the organization's own currency, so the page shows zeros with a currency, not a blank.
  if (currencies.size === 0 && isSupportedCurrency(context.organization.currency)) currencies.add(context.organization.currency);

  const scale = (currency: string) => 10 ** exponentOf(currency);

  return {
    invoices: withInvoices,
    expenses: access.expenses,
    currencies: [...currencies].sort().map((currency): CurrencyFinance => {
      const balance = (groups: Group[] | null) => ({
        amount: money(sumOf(groups, currency, "total") - sumOf(groups, currency, "amountPaid"), currency),
        count: countOf(groups, currency),
      });

      let points: MoneySeriesPoint[] | null = null;
      if (series) {
        const mine = Object.fromEntries(Object.entries(series).map(([name, rows]) => [name, rows.filter((row) => row.currency === currency)]));
        const firstSeen = Object.values(mine)
          .flatMap((rows) => rows.map((row) => row.bucket))
          .sort()[0];
        const from = range.from ?? firstSeen ?? range.to;
        points = bucketsBetween(from, range.to, unit).map((bucket) => {
          const amountsMinor = Object.fromEntries(
            Object.entries(mine).map(([name, rows]) => {
              const row = rows.find((candidate) => candidate.bucket === bucket);
              return [name, row ? fromStored(row.total, currency) : 0n];
            }),
          );
          return {
            bucket,
            label: bucketLabel(bucket, unit),
            values: Object.fromEntries(Object.entries(amountsMinor).map(([name, value]) => [name, Number(value) / scale(currency)])),
            display: Object.fromEntries(Object.entries(amountsMinor).map(([name, value]) => [name, displayMoney(value, currency)])),
            amounts: Object.fromEntries(Object.entries(amountsMinor).map(([name, value]) => [name, money(value, currency).amount])),
          };
        });
      }

      return {
        currency,
        invoiced: withInvoices ? moneyFlow(invoiced as Group[], invoicedBefore as Group[] | null, currency, "total") : null,
        payments: withInvoices ? moneyFlow(payments as Group[], paymentsBefore as Group[] | null, currency, "amount") : null,
        outstanding: withInvoices ? balance(outstanding as Group[]) : null,
        overdue: withInvoices ? balance(overdue as Group[]) : null,
        invoiceStatus: statuses
          ? INVOICE_STATUSES.map((status) => ({
              status,
              label: invoiceStatusLabels[status],
              count: statuses.find((row) => row.currency === currency && row.status === status)?._count._all ?? 0,
            }))
          : null,
        expensesSubmitted: moneyFlow(submitted as Group[], submittedBefore as Group[] | null, currency, "amount"),
        expensesApproved: moneyFlow(approved as Group[], approvedBefore as Group[] | null, currency, "amount"),
        expensesPaid: moneyFlow(paid as Group[], paidBefore as Group[] | null, currency, "amount"),
        series: points ? { unit, points } : null,
      };
    }),
  };
}

export const FINANCE_EXPORT_COLUMNS = ["Period start (UTC)", "Period", "Currency", "Invoiced", "Payments recorded", "Expenses submitted", "Expenses paid"] as const;

/**
 * The finance series as CSV: one row per currency and period bucket, amounts
 * as exact decimals in their own column next to the currency code. For those
 * with `finance:view` only. Bounded by the number of buckets (at most 120)
 * times the number of currencies.
 */
export async function* exportFinance(context: TenantContext, range: ReportRange): AsyncGenerator<string> {
  assertTenantContext(context);
  if (!analyticsAccess(context.role).invoices) throw forbidden("insufficient_role");
  const report = await getFinanceAnalytics(context, range, { detail: true });
  let chunk = csvRow([...FINANCE_EXPORT_COLUMNS]);
  for (const currency of report.currencies) {
    for (const point of currency.series?.points ?? []) {
      chunk += csvRow([
        trusted(point.bucket),
        trusted(currency.series?.unit ?? "day"),
        trusted(currency.currency),
        trusted(point.amounts.invoiced ?? "0"),
        trusted(point.amounts.payments ?? "0"),
        trusted(point.amounts.expensesSubmitted ?? "0"),
        trusted(point.amounts.expensesPaid ?? "0"),
      ]);
    }
  }
  yield chunk;
}
