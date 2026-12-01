import type { Metadata } from "next";
import Link from "next/link";

import { Notice } from "@/features/auth/components/auth-card";
import {
  approveExpenseAction,
  deleteExpenseAction,
  payExpenseAction,
  rejectExpenseAction,
  reopenExpenseAction,
  submitExpenseAction,
} from "@/features/finance/actions";
import { ActionButton } from "@/features/finance/components/action-button";
import { Amount, ExpenseStatusBadge, formatDay, formatInstant, linkClass, PageNotice } from "@/features/finance/components/display";
import { ExpenseForm } from "@/features/finance/components/expense-forms";
import { orNotFound } from "@/features/projects/components/states";
import { getExpense, listCategories } from "@/server/finance/expenses";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Expense" };

export default async function ExpensePage({ params, searchParams }: PageProps<"/[orgSlug]/finance/expenses/[expenseId]">) {
  const { orgSlug, expenseId } = await params;
  const context = await requireTenant(orgSlug);
  // Not found covers an expense that does not exist, one in another organization, and someone else's the viewer may not see.
  const expense = await orNotFound(getExpense(context, expenseId));
  const query = await searchParams;
  const slug = context.organization.slug;
  const base = `/${slug}/finance/expenses`;
  const fields = { orgSlug: slug, expenseId: expense.id };
  const { actions } = expense;
  const canReview = can(context.role, "expenses:review");

  // The category it already has stays selectable while editing, even if archived since.
  const categories = actions.edit ? await listCategories(context, { includeArchived: true }) : [];
  const choices = categories.filter((category) => !category.archived || category.id === expense.categoryId);

  return (
    <div className="space-y-8">
      <PageNotice value={query.notice} />

      <header className="space-y-3">
        <Link href={base} className={`text-sm ${linkClass}`}>
          ← Expenses
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
          <span className="break-words" data-testid="expense-title">
            {expense.title}
          </span>
          <ExpenseStatusBadge status={expense.status} />
        </h1>
        <p className="text-sm text-muted-foreground" data-testid="expense-owner">
          {expense.mine ? "Your expense" : `Filed by ${expense.submittedByName}`} · Created {formatInstant(expense.createdAt)}
        </p>
        {expense.status === "REJECTED" ? (
          <Notice tone="warning">
            <span data-testid="rejection-reason">
              Rejected by {expense.reviewerName}
              {expense.reviewedAt ? ` on ${formatInstant(expense.reviewedAt)}` : ""}. Reason: {expense.rejectionReason}
            </span>
          </Notice>
        ) : null}
      </header>

      <dl className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 lg:grid-cols-3" data-testid="expense-details">
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Amount</dt>
          <dd className="mt-1">
            <Amount value={expense.amount} className="text-lg font-semibold" testId="expense-amount" />
          </dd>
        </div>
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Date of the expense</dt>
          <dd className="mt-1 text-sm">{formatDay(expense.expenseDate)}</dd>
        </div>
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Category</dt>
          <dd className="mt-1 text-sm">
            {expense.categoryName}
            {expense.categoryArchived ? " (archived)" : ""}
          </dd>
        </div>
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Vendor</dt>
          <dd className="mt-1 text-sm break-words">{expense.vendor ?? <span className="text-muted-foreground">Not given</span>}</dd>
        </div>
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Receipt reference</dt>
          <dd className="mt-1 text-sm break-words">{expense.receiptReference ?? <span className="text-muted-foreground">Not given</span>}</dd>
        </div>
        <div className="bg-card p-4">
          <dt className="text-xs text-muted-foreground">Progress</dt>
          <dd className="mt-1 space-y-0.5 text-sm" data-testid="expense-history">
            <p>{expense.submittedAt ? `Submitted ${formatInstant(expense.submittedAt)}` : "Not submitted yet"}</p>
            {expense.reviewedAt && expense.status !== "REJECTED" ? (
              <p>
                Approved by {expense.reviewerName} on {formatInstant(expense.reviewedAt)}
              </p>
            ) : null}
            {expense.paidAt ? (
              <p>
                Marked paid by {expense.paidByName} on {formatInstant(expense.paidAt)}
              </p>
            ) : null}
          </dd>
        </div>
        {expense.description ? (
          <div className="bg-card p-4 sm:col-span-2 lg:col-span-3">
            <dt className="text-xs text-muted-foreground">Details</dt>
            <dd className="mt-1 text-sm break-words whitespace-pre-wrap">{expense.description}</dd>
          </div>
        ) : null}
      </dl>

      {/* What can be done next. Each control is shown only when the service would allow it now; the service decides again when it is used. */}
      <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="expense-actions-heading" data-testid="expense-actions">
        <h2 id="expense-actions-heading" className="text-base font-semibold">
          Next step
        </h2>

        {actions.submit ? (
          <div className="flex flex-wrap items-start gap-2">
            <ActionButton
              action={submitExpenseAction}
              fields={fields}
              label="Submit for approval"
              variant="default"
              confirm={{ label: "Confirm: submit", description: "Once submitted you can no longer change it, unless it is rejected." }}
              testId="submit-expense"
            />
            {actions.remove ? (
              <ActionButton action={deleteExpenseAction} fields={fields} label="Delete draft" variant="ghost" confirm={{ label: "Confirm delete" }} testId="delete-expense" />
            ) : null}
          </div>
        ) : null}

        {actions.reopen ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">Reopen it as a draft to correct it, then submit it again. The rejection stays in the activity log.</p>
            <ActionButton action={reopenExpenseAction} fields={fields} label="Reopen as a draft" testId="reopen-expense" />
          </div>
        ) : null}

        {actions.approve || actions.reject ? (
          <div className="flex flex-wrap items-start gap-2" data-testid="review-controls">
            {actions.approve ? (
              <ActionButton action={approveExpenseAction} fields={fields} label="Approve" variant="default" confirm={{ label: "Confirm: approve" }} testId="approve-expense" />
            ) : null}
            {actions.reject ? (
              <ActionButton
                action={rejectExpenseAction}
                fields={fields}
                label="Reject"
                variant="destructive"
                reason={{ label: "Why is it rejected?", hint: `Shown to ${expense.submittedByName}, who can correct it and submit it again.`, confirmLabel: "Reject expense" }}
                testId="reject-expense"
              />
            ) : null}
          </div>
        ) : null}

        {actions.pay ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              Marking it paid records that the organization has paid this expense. Nothing is transferred by NEXUS, and it cannot be undone here.
            </p>
            <ActionButton action={payExpenseAction} fields={fields} label="Mark as paid" variant="default" confirm={{ label: "Confirm: mark as paid" }} testId="pay-expense" />
          </div>
        ) : null}

        {/* Why nothing is offered, in words. */}
        {expense.status === "SUBMITTED" && expense.mine ? (
          <p className="text-sm text-muted-foreground" data-testid="self-review-note">
            {canReview
              ? "This is your own expense: someone else has to approve or reject it. Nobody reviews their own, whatever their role."
              : "Waiting for a manager, admin or owner to approve or reject it."}
          </p>
        ) : null}
        {expense.status === "APPROVED" && !actions.pay ? (
          <p className="text-sm text-muted-foreground" data-testid="awaiting-payment-note">
            Approved. An owner or admin marks it paid once it has been paid.
          </p>
        ) : null}
        {expense.status === "PAID" ? (
          <p className="text-sm text-muted-foreground" data-testid="paid-note">
            Paid. This expense is final and can no longer be changed.
          </p>
        ) : null}
        {expense.status === "DRAFT" && !expense.mine ? <p className="text-sm text-muted-foreground">A draft can only be changed by the person it belongs to.</p> : null}
        {expense.status === "REJECTED" && !expense.mine ? (
          <p className="text-sm text-muted-foreground">Rejected. {expense.submittedByName} can reopen it, correct it and submit it again.</p>
        ) : null}
      </section>

      {actions.edit ? (
        <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="edit-expense-heading">
          <h2 id="edit-expense-heading" className="mb-4 text-base font-semibold">
            Edit draft
          </h2>
          <ExpenseForm
            orgSlug={slug}
            currency={expense.amount.currency}
            categories={choices}
            today={new Date().toISOString().slice(0, 10)}
            expense={{
              id: expense.id,
              title: expense.title,
              description: expense.description,
              vendor: expense.vendor,
              receiptReference: expense.receiptReference,
              amount: expense.amount.amount,
              categoryId: expense.categoryId,
              expenseDate: expense.expenseDate,
            }}
          />
        </section>
      ) : null}
    </div>
  );
}
