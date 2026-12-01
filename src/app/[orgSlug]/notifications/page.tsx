import type { Metadata } from "next";
import Link from "next/link";
import { BellIcon, BriefcaseIcon, CircleUserIcon, EyeOffIcon, ReceiptIcon, WalletIcon, type LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ActionButton } from "@/features/finance/components/action-button";
import { PageNotice, pageNumber, Pagination, withQuery } from "@/features/finance/components/display";
import { markAllNotificationsReadAction, markNotificationReadAction, openNotificationAction } from "@/features/notifications/actions";
import { NotificationPreferencesForm } from "@/features/notifications/components/preferences-form";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { cn } from "@/lib/utils";
import { getNotificationPreferences, listNotifications } from "@/server/notifications/notifications";
import { categoryDescriptions, categoryLabels, type NotificationCategory } from "@/server/notifications/types";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Notifications" };

const categoryIcons: Record<NotificationCategory, LucideIcon> = { WORK: BriefcaseIcon, EXPENSES: ReceiptIcon, FINANCE: WalletIcon, ACCOUNT: CircleUserIcon };
const stamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function NotificationsPage({ params, searchParams }: PageProps<"/[orgSlug]/notifications">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const query = await searchParams;
  const slug = context.organization.slug;
  const base = `/${slug}/notifications`;

  const unreadOnly = oneOf(query.show, ["unread"] as const) === "unread";
  const [list, preferences] = await Promise.all([
    listNotifications(context, { unreadOnly, page: pageNumber(queryText(query.page)) }),
    getNotificationPreferences(context),
  ]);
  // Where an action returns to: the same filter and page.
  const place = { orgSlug: slug, show: unreadOnly ? "unread" : "", page: String(list.page) };

  return (
    <div className="space-y-8">
      <PageNotice value={query.notice} />

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Notifications</h1>
          <p className="mt-1 text-sm text-muted-foreground" data-testid="unread-count" aria-live="polite">
            {list.unread === 0 ? "You have no unread notifications" : `${list.unread} unread`} in {context.organization.name}. They are yours alone: nobody else
            sees them.
          </p>
        </div>
        {list.unread > 0 ? <ActionButton action={markAllNotificationsReadAction} fields={place} label="Mark all as read" testId="mark-all-read" /> : null}
      </header>

      <nav aria-label="Show" className="flex flex-wrap gap-1.5">
        <Link href={base} aria-current={unreadOnly ? undefined : "true"} className={buttonVariants({ variant: unreadOnly ? "outline" : "default", size: "sm" })}>
          All
        </Link>
        <Link
          href={withQuery(base, { show: "unread" })}
          aria-current={unreadOnly ? "true" : undefined}
          className={buttonVariants({ variant: unreadOnly ? "default" : "outline", size: "sm" })}
        >
          Unread ({list.unread})
        </Link>
      </nav>

      {list.items.length === 0 ? (
        unreadOnly ? (
          <EmptyState title="Nothing unread." testId="no-unread-notifications">
            You are up to date. Notifications you have read are under “All”.
          </EmptyState>
        ) : (
          <EmptyState title="No notifications yet." testId="no-notifications">
            You will be told here when a task is assigned to you, a project you are on changes status, or a decision is made on an expense you filed.
          </EmptyState>
        )
      ) : (
        <>
          <ul className="divide-y rounded-xl border bg-card" data-testid="notification-list">
            {list.items.map((item) => {
              const Icon = item.available ? categoryIcons[item.category] : EyeOffIcon;
              const fields = { ...place, notificationId: item.id };
              return (
                <li key={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3" data-testid="notification-item" data-read={item.read} data-available={item.available}>
                  <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", item.read ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary")}>
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1 basis-56">
                    <p className={cn("flex flex-wrap items-center gap-2 text-sm", item.read ? "text-muted-foreground" : "font-semibold")}>
                      <span className="break-words" data-testid="notification-title">
                        {item.title}
                      </span>
                      {/* Said in words and marked with a dot: not weight or colour alone. */}
                      {item.read ? null : (
                        <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary" data-testid="unread-badge">
                          <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
                          Unread
                        </Badge>
                      )}
                    </p>
                    {item.body ? (
                      <p className="mt-0.5 text-sm break-words text-muted-foreground" data-testid="notification-body">
                        {item.body}
                      </p>
                    ) : null}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {categoryLabels[item.category]} · <time dateTime={item.createdAt.toISOString()}>{stamp.format(item.createdAt)} UTC</time>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-start gap-2">
                    {item.path ? <ActionButton action={openNotificationAction} fields={fields} label="Open" testId="open-notification" /> : null}
                    {item.read ? null : <ActionButton action={markNotificationReadAction} fields={fields} label="Mark as read" variant="ghost" testId="mark-read" />}
                  </div>
                </li>
              );
            })}
          </ul>
          <Pagination
            page={list.page}
            pageCount={list.pageCount}
            href={(page) => withQuery(base, { show: unreadOnly && "unread", page: page > 1 && page })}
            testId="notification-pagination"
          />
        </>
      )}

      <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="preferences-heading">
        <h2 id="preferences-heading" className="flex items-center gap-2 text-base font-semibold">
          <BellIcon className="size-4" aria-hidden="true" />
          What you are notified about
        </h2>
        <p className="mt-1 mb-4 text-sm text-muted-foreground">
          Your choice for {context.organization.name} only; other organizations you belong to have their own. It applies to notifications from now on.
          Notifications appear in NEXUS when you load a page: nothing is sent by email, text message or push.
        </p>
        <NotificationPreferencesForm
          orgSlug={slug}
          choices={preferences.map((preference) => ({
            category: preference.category,
            label: categoryLabels[preference.category],
            description: categoryDescriptions[preference.category],
            enabled: preference.enabled,
            mandatory: preference.mandatory,
          }))}
        />
      </section>
    </div>
  );
}
