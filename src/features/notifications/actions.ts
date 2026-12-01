"use server";

import type { FormState } from "@/lib/form-state";
import { DomainError } from "@/server/errors";
import { markAllNotificationsRead, markNotificationRead, openNotification, setNotificationPreferences } from "@/server/notifications/notifications";
import { OPTIONAL_CATEGORIES, type OptionalCategory } from "@/server/notifications/types";
import type { TenantContext } from "@/server/tenant/context";

import { failureState } from "../organizations/messages";
import type { OrganizationNotice } from "../organizations/notices";
import { idSchema } from "../projects/schemas";
import { tenantAction, text, type ActionOutcome } from "../tenant-action";

/**
 * Notification Server Actions. All go through `tenantAction`: session and
 * active membership first, then a service that acts on the caller's own
 * notifications only.
 *
 * What a request can say: the id of a notification, and which page of the
 * list to return to. It cannot name a recipient, a member or an
 * organization: the services take those from the verified context. A
 * notification id that belongs to someone else, or to another organization,
 * is "not found", exactly like one that does not exist.
 */

/** Back to the list, on the same filter and page the request came from, with a confirmation. */
function back(context: TenantContext, form: FormData, notice: OrganizationNotice): ActionOutcome {
  const query = new URLSearchParams();
  if (text(form, "show") === "unread") query.set("show", "unread");
  const page = Number.parseInt(text(form, "page"), 10);
  if (Number.isInteger(page) && page > 1 && page < 100_000) query.set("page", String(page));
  query.set("notice", notice);
  return { redirectTo: `/${context.organization.slug}/notifications?${query.toString()}` };
}

const notificationId = (form: FormData): string | null => {
  const parsed = idSchema.safeParse(text(form, "notificationId"));
  return parsed.success ? parsed.data : null;
};
const notFoundState = (operation: string) => failureState(new DomainError("not_found", "notification_not_found"), operation);

export async function markNotificationReadAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "markNotificationRead", async (context) => {
    const id = notificationId(form);
    if (!id) return notFoundState("markNotificationRead");
    await markNotificationRead(context, id);
    return back(context, form, "notification-read");
  });
}

export async function markAllNotificationsReadAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "markAllNotificationsRead", async (context) => {
    await markAllNotificationsRead(context);
    return back(context, form, "notifications-read");
  });
}

/** Marks the notification read and goes to what it is about, if the caller may still open it. */
export async function openNotificationAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "openNotification", async (context) => {
    const id = notificationId(form);
    if (!id) return notFoundState("openNotification");
    const path = await openNotification(context, id);
    // The path is built by the service from ids it looked up; nothing from the request is redirected to.
    return path ? { redirectTo: `/${context.organization.slug}${path}` } : back(context, form, "notification-unavailable");
  });
}

/** A checked box is on; an absent one is off. Only the optional categories are read. */
export async function saveNotificationPreferencesAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "saveNotificationPreferences", async (context) => {
    const choices = Object.fromEntries(OPTIONAL_CATEGORIES.map((category) => [category, form.get(`category_${category}`) === "on"])) as Record<OptionalCategory, boolean>;
    await setNotificationPreferences(context, choices);
    return back(context, form, "preferences-saved");
  });
}
