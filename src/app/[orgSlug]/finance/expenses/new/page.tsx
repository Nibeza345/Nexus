import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { linkClass } from "@/features/finance/components/display";
import { ExpenseForm } from "@/features/finance/components/expense-forms";
import { EmptyState } from "@/features/projects/components/states";
import { listCategories } from "@/server/finance/expenses";
import { isSupportedCurrency } from "@/server/finance/money";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "New expense" };

export default async function NewExpensePage({ params }: PageProps<"/[orgSlug]/finance/expenses/new">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const base = `/${slug}/finance/expenses`;
  const categories = await listCategories(context);
  const currency = context.organization.currency;
  const canManageCategories = can(context.role, "expense_categories:manage");

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <Link href={base} className={`text-sm ${linkClass}`}>
          ← Expenses
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">New expense</h1>
        <p className="text-sm text-muted-foreground">
          Saved as a draft under your name. Submit it when it is ready; someone else then approves or rejects it.
        </p>
      </header>

      {!isSupportedCurrency(currency) ? (
        <EmptyState title={`Expenses cannot be recorded in ${currency}.`} testId="unsupported-currency">
          NEXUS handles a fixed list of currencies exactly, and this one is not on it. An owner or admin can choose a supported
          currency in the organization settings.
        </EmptyState>
      ) : categories.length === 0 ? (
        <EmptyState
          title="There are no expense categories yet."
          testId="no-categories-for-expense"
          action={
            canManageCategories ? (
              <Link href={`${base}/categories`} className={buttonVariants({ variant: "outline" })}>
                Create a category
              </Link>
            ) : undefined
          }
        >
          {canManageCategories ? "Every expense is filed under a category." : "An owner or admin needs to create at least one category first."}
        </EmptyState>
      ) : (
        <section className="rounded-xl border bg-card p-4 sm:p-5">
          <ExpenseForm orgSlug={slug} currency={currency} categories={categories} today={new Date().toISOString().slice(0, 10)} />
        </section>
      )}
    </div>
  );
}
