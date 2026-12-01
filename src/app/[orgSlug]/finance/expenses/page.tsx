import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Amount, ExpenseStatusBadge, formatDay, PageNotice, pageNumber, Pagination, withQuery } from "@/features/finance/components/display";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { EXPENSE_SORTS, listCategories, listExpenses } from "@/server/finance/expenses";
import { isUuid } from "@/server/projects/access";
import { EXPENSE_STATUSES, expenseStatusLabels } from "@/server/rbac/finance";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Expenses" };

const sortLabels = { newest: "Newest first", oldest: "Oldest first", amount: "Largest amount first" } as const;

export default async function ExpensesPage({ params, searchParams }: PageProps<"/[orgSlug]/finance/expenses">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const slug = context.organization.slug;
  const base = `/${slug}/finance/expenses`;

  // Every value from the URL is checked against a closed list or bounded before use.
  const query = await searchParams;
  const search = queryText(query.q);
  const status = oneOf(query.status, EXPENSE_STATUSES);
  const scope = oneOf(query.scope, ["all"] as const);
  const categoryParam = queryText(query.category);
  const categoryId = isUuid(categoryParam) ? categoryParam : undefined;
  const sort = oneOf(query.sort, EXPENSE_SORTS) ?? "newest";

  const [expenses, categories] = await Promise.all([
    // "all" is honoured by the service only for those allowed to see everyone's.
    listExpenses(context, { search, status, scope: scope ?? "mine", categoryId, sort, page: pageNumber(queryText(query.page)) }),
    listCategories(context, { includeArchived: true }),
  ]);
  const showingAll = expenses.seesAll && scope === "all";
  const filtered = Boolean(search || status || categoryId || showingAll || sort !== "newest");
  const first = (expenses.page - 1) * expenses.pageSize + 1;

  return (
    <div className="space-y-6">
      <PageNotice value={query.notice} />
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Expenses</h1>
          <p className="mt-1 text-sm text-muted-foreground" data-testid="expense-scope">
            {showingAll ? `Everyone’s expenses in ${context.organization.name}.` : "Your own expenses."}{" "}
            {expenses.seesAll ? "Nobody approves their own expense." : "A manager, admin or owner reviews what you submit."}
          </p>
        </div>
        <Link href={`${base}/new`} className={buttonVariants()} data-testid="new-expense-link">
          New expense
        </Link>
      </header>

      <form
        key={[search, status, scope, categoryId, sort].join("|")}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter expenses"
      >
        <div className="min-w-44 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search by title or vendor
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search expenses" maxLength={100} />
        </div>
        {expenses.seesAll ? (
          <div className="space-y-1">
            <label htmlFor="scope" className="text-xs text-muted-foreground">
              Whose
            </label>
            <NativeSelect id="scope" name="scope" defaultValue={showingAll ? "all" : ""} className="w-auto">
              <option value="">Mine</option>
              <option value="all">Everyone’s</option>
            </NativeSelect>
          </div>
        ) : null}
        <div className="space-y-1">
          <label htmlFor="status" className="text-xs text-muted-foreground">
            Status
          </label>
          <NativeSelect id="status" name="status" defaultValue={status ?? ""} className="w-auto">
            <option value="">Any status</option>
            {EXPENSE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {expenseStatusLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="category" className="text-xs text-muted-foreground">
            Category
          </label>
          <NativeSelect id="category" name="category" defaultValue={categoryId ?? ""} className="w-auto max-w-44">
            <option value="">Any category</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
                {category.archived ? " (archived)" : ""}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="sort" className="text-xs text-muted-foreground">
            Sort
          </label>
          <NativeSelect id="sort" name="sort" defaultValue={sort} className="w-auto">
            {EXPENSE_SORTS.map((value) => (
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

      {expenses.items.length === 0 ? (
        filtered ? (
          <EmptyState title="No expenses match these filters." testId="no-matching-expenses">
            Try a different search, or clear the filters.
          </EmptyState>
        ) : (
          <EmptyState title="You have no expenses yet." testId="no-expenses">
            File one with “New expense”. It starts as a draft that only you can change, until you submit it.
          </EmptyState>
        )
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="expense-count" aria-live="polite">
            Showing {first}–{first + expenses.items.length - 1} of {expenses.total}
          </p>
          <ul className="divide-y rounded-xl border bg-card" data-testid="expense-list">
            {expenses.items.map((expense) => (
              <li key={expense.id} data-testid="expense-row">
                <Link
                  href={`${base}/${expense.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span className="truncate">{expense.title}</span>
                      <ExpenseStatusBadge status={expense.status} />
                      {expense.mine && showingAll ? <Badge variant="secondary">Yours</Badge> : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[showingAll ? expense.submittedByName : null, expense.categoryName, expense.vendor, formatDay(expense.expenseDate)]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Amount value={expense.amount} className="text-sm font-medium" />
                </Link>
              </li>
            ))}
          </ul>
          <Pagination
            page={expenses.page}
            pageCount={expenses.pageCount}
            href={(page) =>
              withQuery(base, {
                q: search,
                scope: showingAll && "all",
                status,
                category: categoryId,
                sort: sort !== "newest" && sort,
                page: page > 1 && page,
              })
            }
            testId="expense-pagination"
          />
        </>
      )}
    </div>
  );
}
