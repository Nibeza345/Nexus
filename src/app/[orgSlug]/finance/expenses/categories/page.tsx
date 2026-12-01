import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { archiveCategoryAction, restoreCategoryAction } from "@/features/finance/actions";
import { ActionButton } from "@/features/finance/components/action-button";
import { linkClass, PageNotice, withQuery } from "@/features/finance/components/display";
import { CategoryCreateForm, CategoryRenameForm } from "@/features/finance/components/expense-forms";
import { EmptyState, PermissionDenied } from "@/features/projects/components/states";
import { listCategories } from "@/server/finance/expenses";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Expense categories" };

export default async function ExpenseCategoriesPage({ params, searchParams }: PageProps<"/[orgSlug]/finance/expenses/categories">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const expensesPath = `/${slug}/finance/expenses`;

  if (!can(context.role, "expense_categories:manage")) {
    return (
      <PermissionDenied title="You cannot manage expense categories" backHref={expensesPath} backLabel="Back to expenses">
        Categories are managed by owners and admins.
      </PermissionDenied>
    );
  }

  const query = await searchParams;
  const categories = await listCategories(context, { includeArchived: true });

  return (
    <div className="space-y-6">
      <PageNotice value={query.notice} />
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Expense categories</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every expense is filed under one. A category is never deleted: archive it to stop new expenses using it; expenses
          already filed under it keep it.
        </p>
      </header>

      {categories.length === 0 ? (
        <EmptyState title="No categories yet." testId="no-categories">
          Create the first one below. Nobody can file an expense until there is at least one.
        </EmptyState>
      ) : (
        <ul className="divide-y rounded-xl border bg-card" data-testid="category-list">
          {categories.map((category) => (
            <li key={category.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3" data-testid="category-row" data-archived={category.archived}>
              {category.archived ? (
                <p className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm font-medium">
                  <span className="break-words">{category.name}</span>
                  <Badge variant="outline" className="text-muted-foreground">
                    Archived
                  </Badge>
                </p>
              ) : (
                <CategoryRenameForm orgSlug={slug} categoryId={category.id} name={category.name} />
              )}
              <Link href={withQuery(expensesPath, { scope: "all", category: category.id })} className={`pt-1.5 text-xs ${linkClass}`}>
                {category.expenseCount} {category.expenseCount === 1 ? "expense" : "expenses"}
              </Link>
              {category.archived ? (
                <ActionButton action={restoreCategoryAction} fields={{ orgSlug: slug, categoryId: category.id }} label="Restore" testId="restore-category" />
              ) : (
                <ActionButton
                  action={archiveCategoryAction}
                  fields={{ orgSlug: slug, categoryId: category.id }}
                  label="Archive"
                  variant="ghost"
                  confirm={{ label: "Confirm archive" }}
                  testId="archive-category"
                />
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="new-category-heading">
        <h2 id="new-category-heading" className="mb-4 text-base font-semibold">
          New category
        </h2>
        <CategoryCreateForm orgSlug={slug} />
      </section>
    </div>
  );
}
