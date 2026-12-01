"use client";

import { useActionState, useId, useState } from "react";
import { Loader2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { idleState, type FormState } from "@/lib/form-state";

type Action = (previous: FormState, form: FormData) => Promise<FormState>;

/**
 * One button that runs one Server Action, with the ids it needs as hidden
 * fields. Optionally asks first: a plain confirmation, or a confirmation that
 * requires a typed reason (voiding, reversing, rejecting).
 *
 * The button only sends a request. Whether the action is allowed is decided
 * by the server each time; a refusal is shown under the button.
 */
export function ActionButton({
  action,
  fields,
  label,
  variant = "outline",
  confirm,
  reason,
  testId,
}: {
  action: Action;
  /** Hidden fields: the organization slug and the ids of what is acted on. */
  fields: Record<string, string>;
  label: string;
  variant?: "default" | "outline" | "destructive" | "ghost";
  /** Ask before sending. `label` is the wording of the second button. */
  confirm?: { label: string; description?: string };
  /** Ask for a reason before sending. Implies a confirmation step. */
  reason?: { label: string; hint: string; confirmLabel: string };
  testId: string;
}) {
  const [state, formAction, pending] = useActionState(action, idleState);
  const [asking, setAsking] = useState(false);
  const reasonId = useId();
  const twoStep = Boolean(confirm || reason);
  const reasonError = state.fieldErrors?.reason;
  const spinner = pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null;

  return (
    <form action={formAction} className="space-y-2" data-testid={testId}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}

      {!twoStep ? (
        <Button type="submit" variant={variant} disabled={pending} aria-busy={pending || undefined}>
          {spinner}
          {label}
        </Button>
      ) : !asking ? (
        <Button type="button" variant={variant} onClick={() => setAsking(true)}>
          {label}
        </Button>
      ) : (
        <div className="space-y-2 rounded-lg border p-3" role="group" aria-label={label}>
          {confirm?.description ? <p className="text-sm text-muted-foreground">{confirm.description}</p> : null}
          {reason ? (
            <div className="space-y-1.5">
              <Label htmlFor={reasonId}>{reason.label}</Label>
              <Input
                id={reasonId}
                name="reason"
                required
                maxLength={500}
                defaultValue={state.values?.reason}
                aria-invalid={reasonError ? true : undefined}
                aria-describedby={`${reasonId}-help`}
                autoFocus
              />
              <p id={`${reasonId}-help`} className={reasonError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {reasonError ?? reason.hint}
              </p>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant={variant === "outline" ? "default" : variant} disabled={pending} aria-busy={pending || undefined}>
              {spinner}
              {reason?.confirmLabel ?? confirm?.label}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAsking(false)} disabled={pending}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {state.status === "error" && state.message ? (
        <p role="alert" className="text-sm text-destructive" data-testid={`${testId}-error`}>
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
