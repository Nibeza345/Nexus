import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";

import type { FormState } from "@/lib/form-state";
import type { TenantContext } from "@/server/tenant/context";
import { requireTenant } from "@/server/tenant/require-tenant";

import { failureState } from "./organizations/messages";

/**
 * The shape every tenant-scoped Server Action shares.
 *
 *   1. `requireTenant(slug)`: the session and an active membership, read
 *      from the database. The slug in the form is only a lookup key; a slug
 *      the user does not belong to ends in the not-found page.
 *   2. The action validates its input and calls a service, which re-reads
 *      the actor's role under a lock and decides.
 *   3. On success a redirect; on failure a message from a closed list.
 *
 * No organization id is ever taken from the request.
 */

export const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

export type ActionOutcome = { redirectTo: string } | FormState;

/**
 * Runs a tenant-scoped operation and converts its outcome. `redirect` is
 * called outside the try block because it works by throwing.
 */
export async function tenantAction(
  form: FormData,
  operation: string,
  run: (context: TenantContext) => Promise<ActionOutcome>,
): Promise<FormState> {
  const context = await requireTenant(text(form, "orgSlug"));

  let outcome: ActionOutcome;
  try {
    outcome = await run(context);
  } catch (error) {
    // Redirects and not-found are thrown by the framework: let them through.
    unstable_rethrow(error);
    return failureState(error, operation);
  }
  if ("redirectTo" in outcome) {
    // Something in this organization changed. Pages of it that the browser
    // already holds (a list visited before an edit, say) must not be shown
    // again from its cache after the redirect.
    revalidatePath(`/${context.organization.slug}`, "layout");
    redirect(outcome.redirectTo);
  }
  return outcome;
}
