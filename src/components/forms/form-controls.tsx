"use client";

import { useLayoutEffect, useRef } from "react";
import { CircleAlertIcon, CircleCheckIcon, Loader2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

import type { FormState } from "@/lib/form-state";

interface FieldProps
  extends Omit<React.ComponentProps<typeof Input>, "id" | "name" | "aria-invalid" | "aria-describedby"> {
  name: string;
  label: string;
  hint?: string;
  state: FormState;
}

/** A labelled input wired to a form state: its error, and its last value. */
export function Field({ name, label, hint, state, type = "text", ...props }: FieldProps) {
  const error = state.fieldErrors?.[name];
  const describedBy = error ? `${name}-error` : hint ? `${name}-hint` : undefined;
  const input = useRef<HTMLInputElement>(null);

  // A typed password must not outlive the page it was typed on. Next.js
  // keeps a page mounted but hidden after navigating away, and would restore
  // the value on Back, which browsers deliberately never do for password
  // fields. This cleanup runs when the page is hidden and when it unmounts.
  useLayoutEffect(() => {
    if (type !== "password") return;
    const element = input.current;
    return () => {
      if (element) element.value = "";
    };
  }, [type]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        ref={input}
        id={name}
        name={name}
        type={type}
        // Passwords are never sent back from the server.
        defaultValue={type === "password" ? undefined : state.values?.[name]}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...props}
      />
      {error ? (
        <p id={`${name}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={`${name}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Form-level feedback. Announced to assistive technology when it appears. */
export function FormMessage({ state, className }: { state: FormState; className?: string }) {
  if (!state.message || state.status === "idle") return null;
  const isError = state.status === "error";
  const Icon = isError ? CircleAlertIcon : CircleCheckIcon;

  return (
    <p
      role={isError ? "alert" : "status"}
      data-testid="form-message"
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
        isError
          ? "border-destructive/25 bg-destructive/10 text-destructive"
          : "border-success/25 bg-success/10 text-success",
        className,
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{state.message}</span>
    </p>
  );
}

export function SubmitButton({
  pending,
  children,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { pending: boolean }) {
  return (
    <Button
      type="submit"
      size="lg"
      disabled={pending}
      aria-busy={pending || undefined}
      className={cn("w-full", className)}
      {...props}
    >
      {pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null}
      {children}
    </Button>
  );
}
