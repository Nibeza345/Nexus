"use client";

import { useActionState } from "react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { idleState } from "@/lib/form-state";

import { SelectField, TextareaField } from "../../projects/components/fields";
import { createCategoryAction, createExpenseAction, renameCategoryAction, updateExpenseAction } from "../actions";

export interface ExpenseFormValues {
  id: string;
  title: string;
  description: string | null;
  vendor: string | null;
  receiptReference: string | null;
  /** A plain decimal, as stored. */
  amount: string;
  categoryId: string;
  expenseDate: string;
}

/**
 * Create or edit a draft expense. There is no field for who it belongs to or
 * what state it is in: it belongs to whoever is signed in, and it starts as a
 * draft.
 */
export function ExpenseForm({
  orgSlug,
  currency,
  categories,
  expense,
  today,
}: {
  orgSlug: string;
  currency: string;
  categories: { id: string; name: string }[];
  expense?: ExpenseFormValues;
  today: string;
}) {
  const [state, action, pending] = useActionState(expense ? updateExpenseAction : createExpenseAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate data-testid="expense-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {expense ? <input type="hidden" name="expenseId" value={expense.id} /> : null}

      <Field name="title" label="What was it for?" required maxLength={160} defaultValue={state.values?.title ?? expense?.title ?? ""} state={state} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          name="amount"
          label={`Amount (${currency})`}
          inputMode="decimal"
          required
          maxLength={14}
          defaultValue={state.values?.amount ?? expense?.amount ?? ""}
          state={state}
          hint="A plain number, such as 1250 or 1250.50."
        />
        <Field
          name="expenseDate"
          label="Date of the expense"
          type="date"
          required
          defaultValue={state.values?.expenseDate ?? expense?.expenseDate ?? today}
          state={state}
        />
        <SelectField
          name="categoryId"
          label="Category"
          state={state}
          required
          defaultValue={expense?.categoryId ?? ""}
          placeholder="Choose a category"
          options={categories.map((category) => ({ value: category.id, label: category.name }))}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="vendor" label="Vendor" maxLength={160} defaultValue={state.values?.vendor ?? expense?.vendor ?? ""} state={state} hint="Optional. Who was paid." />
        <Field
          name="receiptReference"
          label="Receipt reference"
          maxLength={120}
          defaultValue={state.values?.receiptReference ?? expense?.receiptReference ?? ""}
          state={state}
          hint="Optional. A receipt number, or where the receipt is kept. Files cannot be attached."
        />
      </div>
      <TextareaField name="description" label="Details" state={state} defaultValue={expense?.description ?? ""} rows={3} maxLength={2000} hint="Optional." />
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        {expense ? "Save draft" : "Save as draft"}
      </SubmitButton>
    </form>
  );
}

export function CategoryCreateForm({ orgSlug }: { orgSlug: string }) {
  const [state, action, pending] = useActionState(createCategoryAction, idleState);
  return (
    <form action={action} className="space-y-3" noValidate data-testid="category-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <Field
        name="name"
        label="Category name"
        required
        maxLength={80}
        defaultValue={state.values?.name ?? ""}
        state={state}
        hint="Unique in this organization. Capital letters do not make a different name."
      />
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        Create category
      </SubmitButton>
    </form>
  );
}

/** Rename in place. One per category row, so its field ids carry the category id. */
export function CategoryRenameForm({ orgSlug, categoryId, name }: { orgSlug: string; categoryId: string; name: string }) {
  const [state, action, pending] = useActionState(renameCategoryAction, idleState);
  const error = state.fieldErrors?.name ?? (state.status === "error" ? state.message : undefined);
  const inputId = `category-name-${categoryId}`;
  return (
    <form action={action} className="min-w-0 flex-1 space-y-1" noValidate data-testid="category-rename-form">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="categoryId" value={categoryId} />
      <div className="flex items-center gap-2">
        <label htmlFor={inputId} className="sr-only">
          Name of {name}
        </label>
        <Input
          id={inputId}
          name="name"
          required
          maxLength={80}
          defaultValue={state.values?.name ?? name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
          className="max-w-xs"
        />
        <Button type="submit" variant="outline" disabled={pending} aria-busy={pending || undefined}>
          Rename
        </Button>
      </div>
      {error ? (
        <p id={`${inputId}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}
