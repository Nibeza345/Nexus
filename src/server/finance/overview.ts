import "server-only";

import { db } from "@/server/db/client";
import { forbidden } from "@/server/errors";
import { parseDate } from "@/server/projects/access";
import { can } from "@/server/rbac/permissions";
import { assertTenantContext, type TenantContext } from "@/server/tenant/context";

import { isSupportedCurrency } from "./money";
import { minor, money, todayUtc, type Money } from "./shared";

/**
 * The financial overview: figures computed from the organization's own
 * invoices, payments and expenses, by the database, on each request.
 *
 * What each figure is, and is not:
 *
 * - "Invoiced" is the total of invoices issued in the period (void ones
 *   excluded). It is not revenue recognised under any accounting standard.
 * - "Payments recorded" is the total of payments entered by hand with a
 *   payment date in the period (reversed ones excluded). It is not a bank
 *   balance and nothing verifies it against one.
 * - "Outstanding" and "overdue" are as of now, whatever the period: what is
 *   still owed on issued invoices, and the part of it past its due date.
 * - "Approved expenses" are approved and not yet marked paid. "Paid
 *   expenses" are those marked paid in the period. The two never overlap.
 * - "Awaiting approval" is as of now.
 *
 * Currencies are never added together and never converted. Every figure is
 * reported once per currency that has any data.
 */

export interface CurrencyOverview {
  currency: string;
  invoiced: Money;
  invoicedCount: number;
  paymentsRecorded: Money;
  paymentCount: number;
  outstanding: Money;
  outstandingCount: number;
  overdue: Money;
  overdueCount: number;
  approvedExpenses: Money;
  approvedExpenseCount: number;
  paidExpenses: Money;
  paidExpenseCount: number;
  pendingExpenses: Money;
  pendingExpenseCount: number;
}

export interface FinancialOverview {
  /** The period the period-bound figures cover, inclusive (YYYY-MM-DD). */
  from: string;
  to: string;
  /** The day "outstanding", "overdue" and "awaiting approval" are as of. */
  asOf: string;
  currencies: CurrencyOverview[];
}

type Sum = { toFixed(decimals: number): string } | null;

/** The default period: the current calendar year to date, in UTC. */
export function defaultPeriod(today: string = todayUtc()): { from: string; to: string } {
  return { from: `${today.slice(0, 4)}-01-01`, to: today };
}

/**
 * A period from untrusted input. Either bound that is missing or not a real
 * date falls back to the default; a reversed range is put the right way round.
 */
export function resolvePeriod(from: unknown, to: unknown, today: string = todayUtc()): { from: string; to: string } {
  const fallback = defaultPeriod(today);
  const valid = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    try {
      parseDate(value);
      return value;
    } catch {
      return null;
    }
  };
  const start = valid(from) ?? fallback.from;
  const end = valid(to) ?? fallback.to;
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

export async function getFinancialOverview(
  context: TenantContext,
  period: { from: string; to: string },
  options: { today?: string } = {},
): Promise<FinancialOverview> {
  assertTenantContext(context);
  if (!can(context.role, "finance:view")) throw forbidden("insufficient_role");
  const organizationId = context.organization.id;
  const asOf = options.today ?? todayUtc();
  const from = parseDate(period.from);
  const to = parseDate(period.to);
  // paid_at is a timestamp: the period's last day runs to the end of that day.
  const endOfTo = new Date(to.getTime() + 24 * 60 * 60 * 1000);
  const owed = { in: ["ISSUED", "PARTIALLY_PAID"] as ("ISSUED" | "PARTIALLY_PAID")[] };

  // Seven grouped aggregates, each scoped to the organization. No row is loaded.
  const [invoiced, payments, outstanding, overdue, approved, paid, pending] = await Promise.all([
    db().invoice.groupBy({
      by: ["currency"],
      where: { organizationId, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, issueDate: { gte: from, lte: to } },
      _sum: { total: true },
      _count: { _all: true },
    }),
    db().payment.groupBy({
      by: ["currency"],
      where: { organizationId, reversedAt: null, paidOn: { gte: from, lte: to } },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db().invoice.groupBy({
      by: ["currency"],
      where: { organizationId, status: owed },
      _sum: { total: true, amountPaid: true },
      _count: { _all: true },
    }),
    db().invoice.groupBy({
      by: ["currency"],
      where: { organizationId, status: owed, dueDate: { lt: parseDate(asOf) } },
      _sum: { total: true, amountPaid: true },
      _count: { _all: true },
    }),
    db().expense.groupBy({
      by: ["currency"],
      where: { organizationId, status: "APPROVED", expenseDate: { gte: from, lte: to } },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db().expense.groupBy({
      by: ["currency"],
      where: { organizationId, status: "PAID", paidAt: { gte: from, lt: endOfTo } },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db().expense.groupBy({
      by: ["currency"],
      where: { organizationId, status: "SUBMITTED" },
      _sum: { amount: true },
      _count: { _all: true },
    }),
  ]);

  const currencies = new Set<string>();
  for (const groups of [invoiced, payments, outstanding, overdue, approved, paid, pending]) {
    for (const group of groups) if (isSupportedCurrency(group.currency)) currencies.add(group.currency);
  }
  // An organization with nothing yet still gets a row, in its own currency.
  if (currencies.size === 0 && isSupportedCurrency(context.organization.currency)) currencies.add(context.organization.currency);

  const sum = (value: Sum, currency: string): bigint => (value === null ? 0n : minor(value, currency));
  const pick = <T extends { currency: string }>(groups: T[], currency: string): T | undefined =>
    groups.find((group) => group.currency === currency);

  return {
    from: period.from,
    to: period.to,
    asOf,
    currencies: [...currencies].sort().map((currency) => {
      const owedGroup = pick(outstanding, currency);
      const overdueGroup = pick(overdue, currency);
      return {
        currency,
        invoiced: money(sum(pick(invoiced, currency)?._sum.total ?? null, currency), currency),
        invoicedCount: pick(invoiced, currency)?._count._all ?? 0,
        paymentsRecorded: money(sum(pick(payments, currency)?._sum.amount ?? null, currency), currency),
        paymentCount: pick(payments, currency)?._count._all ?? 0,
        outstanding: money(sum(owedGroup?._sum.total ?? null, currency) - sum(owedGroup?._sum.amountPaid ?? null, currency), currency),
        outstandingCount: owedGroup?._count._all ?? 0,
        overdue: money(sum(overdueGroup?._sum.total ?? null, currency) - sum(overdueGroup?._sum.amountPaid ?? null, currency), currency),
        overdueCount: overdueGroup?._count._all ?? 0,
        approvedExpenses: money(sum(pick(approved, currency)?._sum.amount ?? null, currency), currency),
        approvedExpenseCount: pick(approved, currency)?._count._all ?? 0,
        paidExpenses: money(sum(pick(paid, currency)?._sum.amount ?? null, currency), currency),
        paidExpenseCount: pick(paid, currency)?._count._all ?? 0,
        pendingExpenses: money(sum(pick(pending, currency)?._sum.amount ?? null, currency), currency),
        pendingExpenseCount: pick(pending, currency)?._count._all ?? 0,
      };
    }),
  };
}
