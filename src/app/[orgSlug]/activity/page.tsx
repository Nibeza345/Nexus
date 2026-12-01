import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { linkClass, pageNumber, Pagination, withQuery } from "@/features/finance/components/display";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { listActivity, listActivityActors } from "@/server/activity/activity";
import { ACTIVITY_CATEGORIES, ACTIVITY_ENTITY_TYPES, activityCategoryLabels, activityEntityLabels } from "@/server/activity/describe";
import { isDay } from "@/server/analytics/range";
import { isUuid } from "@/server/projects/access";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Activity" };

const stamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function ActivityPage({ params, searchParams }: PageProps<"/[orgSlug]/activity">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const query = await searchParams;
  const slug = context.organization.slug;
  const base = `/${slug}/activity`;

  // Every value from the URL is checked against a closed list or a strict format before it is used. Unknown values are ignored.
  const search = queryText(query.q);
  const category = oneOf(query.category, ACTIVITY_CATEGORIES);
  const entityType = oneOf(query.type, ACTIVITY_ENTITY_TYPES);
  const actorText = queryText(query.actor);
  const actor = actorText === "me" || isUuid(actorText) ? actorText : undefined;
  const fromText = queryText(query.from);
  const toText = queryText(query.to);
  const from = isDay(fromText) ? fromText : undefined;
  const to = isDay(toText) ? toText : undefined;

  const [activity, actors] = await Promise.all([
    listActivity(context, { search, category, entityType, actor, from, to, page: pageNumber(queryText(query.page)) }),
    listActivityActors(context),
  ]);
  const filters = { q: search, category, type: entityType, actor, from, to };
  const filtered = Boolean(search || category || entityType || actor || from || to);
  const first = (activity.page - 1) * activity.pageSize + 1;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Activity</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground" data-testid="activity-scope">
          {activity.scope === "all"
            ? `Everything recorded in ${context.organization.name}: who did what, and when.`
            : "What was recorded about the projects you are on, your own expenses, and anything else you can open. The organization’s full history is for owners and admins."}{" "}
          The record is permanent: entries cannot be edited or removed. Times are UTC.
        </p>
      </header>

      <form
        key={[search, category, entityType, actor, from, to].join("|")}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter activity"
      >
        <div className="min-w-44 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search events, people, invoice numbers
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search activity" maxLength={100} />
        </div>
        <div className="space-y-1">
          <label htmlFor="category" className="text-xs text-muted-foreground">
            Category
          </label>
          <NativeSelect id="category" name="category" defaultValue={category ?? ""} className="w-auto max-w-52">
            <option value="">Any category</option>
            {ACTIVITY_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {activityCategoryLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="type" className="text-xs text-muted-foreground">
            About
          </label>
          <NativeSelect id="type" name="type" defaultValue={entityType ?? ""} className="w-auto">
            <option value="">Anything</option>
            {ACTIVITY_ENTITY_TYPES.map((value) => (
              <option key={value} value={value}>
                {activityEntityLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="actor" className="text-xs text-muted-foreground">
            Done by
          </label>
          <NativeSelect id="actor" name="actor" defaultValue={actor ?? ""} className="w-auto max-w-44">
            <option value="">Anyone</option>
            <option value="me">Me</option>
            {actors
              .filter((person) => person.memberId !== context.membership.id)
              .map((person) => (
                <option key={person.memberId} value={person.memberId}>
                  {person.name}
                </option>
              ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="from" className="text-xs text-muted-foreground">
            From
          </label>
          <Input id="from" name="from" type="date" defaultValue={from ?? ""} className="w-auto" />
        </div>
        <div className="space-y-1">
          <label htmlFor="to" className="text-xs text-muted-foreground">
            To
          </label>
          <Input id="to" name="to" type="date" defaultValue={to ?? ""} className="w-auto" />
        </div>
        <Button type="submit" variant="outline">
          Apply
        </Button>
        {filtered ? (
          <Link href={base} className={buttonVariants({ variant: "ghost" })}>
            Clear
          </Link>
        ) : null}
      </form>

      {activity.items.length === 0 ? (
        filtered ? (
          <EmptyState title="No activity matches these filters." testId="no-matching-activity">
            Try a different search or period, or clear the filters.
          </EmptyState>
        ) : (
          <EmptyState title="Nothing has been recorded yet." testId="no-activity">
            {activity.scope === "all" ? "Changes to projects, tasks, people and finances will appear here as they happen." : "Entries appear here once something happens on a project you are on, or to an expense you filed."}
          </EmptyState>
        )
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="activity-count" aria-live="polite">
            Showing {first}–{first + activity.items.length - 1} of {activity.total}, newest first
          </p>
          <ol className="divide-y rounded-xl border bg-card" data-testid="activity-list">
            {activity.items.map((entry) => (
              <li key={entry.id} className="space-y-1 px-4 py-3" data-testid="activity-item" data-action={entry.action}>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <time dateTime={entry.createdAt.toISOString()}>{stamp.format(entry.createdAt)} UTC</time>
                  <Badge variant="outline" data-testid="activity-label">
                    {entry.label}
                  </Badge>
                </p>
                <p className="text-sm break-words">
                  <span className={entry.actor.kind === "member" ? "font-medium" : "font-medium text-muted-foreground"} data-testid="activity-actor">
                    {entry.actor.name}
                    {entry.actor.isSelf ? " (you)" : ""}
                  </span>{" "}
                  <span className="text-muted-foreground">·</span> <span data-testid="activity-summary">{entry.summary}</span>
                </p>
                {entry.target ? (
                  // What the record is called now, kept apart from the sentence about then.
                  <p className="text-xs text-muted-foreground" data-testid="activity-target">
                    {entry.target.kind}
                    {entry.target.currentName ? (
                      <>
                        , now called{" "}
                        {entry.target.path ? (
                          <Link href={`/${slug}${entry.target.path}`} className={linkClass}>
                            {entry.target.currentName}
                          </Link>
                        ) : (
                          <span className="text-foreground">{entry.target.currentName}</span>
                        )}
                      </>
                    ) : entry.target.path ? (
                      <>
                        :{" "}
                        <Link href={`/${slug}${entry.target.path}`} className={linkClass}>
                          open
                        </Link>
                      </>
                    ) : null}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
          <Pagination page={activity.page} pageCount={activity.pageCount} href={(page) => withQuery(base, { ...filters, page: page > 1 && page })} testId="activity-pagination" />
        </>
      )}
    </div>
  );
}
