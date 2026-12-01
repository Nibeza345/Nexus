"use client";

import { useActionState } from "react";

import { FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { idleState } from "@/lib/form-state";

import { saveNotificationPreferencesAction } from "../actions";

export interface PreferenceChoice {
  category: string;
  label: string;
  description: string;
  enabled: boolean;
  mandatory: boolean;
}

/**
 * Which kinds of notification the signed-in member receives in this
 * organization. The mandatory kind is shown, ticked and disabled, so that
 * it is clear it exists and cannot be turned off; it is not sent with the
 * form, and the server would not accept it if it were.
 */
export function NotificationPreferencesForm({ orgSlug, choices }: { orgSlug: string; choices: PreferenceChoice[] }) {
  const [state, action, pending] = useActionState(saveNotificationPreferencesAction, idleState);

  return (
    <form action={action} className="space-y-4" data-testid="notification-preferences">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <fieldset className="space-y-3">
        <legend className="sr-only">Notification categories</legend>
        {choices.map((choice) => {
          const id = `category_${choice.category}`;
          return (
            <div key={choice.category} className="flex items-start gap-3">
              <input
                id={id}
                // A disabled box is not submitted: the mandatory category has no field at all.
                name={choice.mandatory ? undefined : id}
                type="checkbox"
                defaultChecked={choice.enabled}
                disabled={choice.mandatory}
                aria-describedby={`${id}-description`}
                className="mt-0.5 size-4 shrink-0 rounded border-input accent-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
              />
              <div className="min-w-0">
                <label htmlFor={id} className="text-sm font-medium">
                  {choice.label}
                </label>
                <p id={`${id}-description`} className="text-xs text-muted-foreground">
                  {choice.description}
                </p>
              </div>
            </div>
          );
        })}
      </fieldset>
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        Save preferences
      </SubmitButton>
    </form>
  );
}
