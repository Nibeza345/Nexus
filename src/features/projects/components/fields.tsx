"use client";

import { NativeSelect } from "@/components/forms/native-select";
import { Label } from "@/components/ui/label";
import type { FormState } from "@/lib/form-state";
import { cn } from "@/lib/utils";

/** Labelled select and textarea wired to a form state, like `Field` is for inputs. */

function FieldError({ id, error, hint }: { id: string; error?: string; hint?: string }) {
  if (error) {
    return (
      <p id={`${id}-error`} className="text-xs text-destructive">
        {error}
      </p>
    );
  }
  return hint ? (
    <p id={`${id}-hint`} className="text-xs text-muted-foreground">
      {hint}
    </p>
  ) : null;
}

const describedBy = (id: string, error?: string, hint?: string) =>
  error ? `${id}-error` : hint ? `${id}-hint` : undefined;

export function SelectField({
  name,
  label,
  state,
  defaultValue,
  placeholder,
  options,
  hint,
  required,
  disabled,
}: {
  name: string;
  label: string;
  state: FormState;
  defaultValue?: string;
  /** Shown as a first, unselectable option when nothing is chosen yet. */
  placeholder?: string;
  options: readonly { value: string; label: string }[];
  hint?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  const error = state.fieldErrors?.[name];
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <NativeSelect
        id={name}
        name={name}
        // After a failed submit the form shows what the user chose.
        defaultValue={state.values?.[name] ?? defaultValue ?? ""}
        required={required}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(name, error, hint)}
      >
        {placeholder ? (
          <option value="" disabled={required}>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
      <FieldError id={name} error={error} hint={hint} />
    </div>
  );
}

export function TextareaField({
  name,
  label,
  state,
  defaultValue,
  hint,
  rows = 4,
  maxLength,
}: {
  name: string;
  label: string;
  state: FormState;
  defaultValue?: string;
  hint?: string;
  rows?: number;
  maxLength?: number;
}) {
  const error = state.fieldErrors?.[name];
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <textarea
        id={name}
        name={name}
        rows={rows}
        maxLength={maxLength}
        defaultValue={state.values?.[name] ?? defaultValue ?? ""}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(name, error, hint)}
        className={cn(
          "w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-2 text-base outline-none md:text-sm",
          "placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          "aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30",
        )}
      />
      <FieldError id={name} error={error} hint={hint} />
    </div>
  );
}
