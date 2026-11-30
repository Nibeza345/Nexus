/**
 * What a Server Action returns to its form. Plain data only: it crosses to
 * the browser, so it must never carry a password, a token or a raw error.
 */
export interface FormState {
  status: "idle" | "error" | "success";
  /** Form-level message. */
  message?: string;
  /** One message per field name. */
  fieldErrors?: Record<string, string>;
  /** Non-secret values to put back in the form after an error. */
  values?: Record<string, string>;
  /** Machine-readable reason, for UI that reacts to a specific failure. */
  code?: string;
}

export const idleState: FormState = { status: "idle" };

/** First validation message per field, from a Zod error. */
export function fieldErrorsOf(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "form");
    errors[field] ??= issue.message;
  }
  return errors;
}
