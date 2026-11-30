import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/features/auth/components/auth-card";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { TaskList } from "@/features/projects/components/task-list";
import { listMyTasks } from "@/server/projects/tasks";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "My tasks" };

export default async function MyTasksPage({ params, searchParams }: PageProps<"/[orgSlug]/tasks">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const query = await searchParams;
  const includeClosed = oneOf(query.show, ["all"] as const) === "all";
  const search = queryText(query.q);
  const tasks = await listMyTasks(context, { includeClosed, search });

  const slug = context.organization.slug;
  const base = `/${slug}/tasks`;
  const filtered = Boolean(includeClosed || search);
  const notice = organizationNoticeFor(query.notice);
  // Anyone above employee who is assigned a task is on its project and manages its tasks.
  const manageTasks = context.role !== "EMPLOYEE";

  return (
    <div className="space-y-6">
      {notice ? <Notice>{notice}</Notice> : null}
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">My tasks</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Tasks assigned to you across your projects, soonest due first.
        </p>
      </header>

      <form
        // Keyed on the current filters so the inputs are rebuilt when the URL changes.
        key={[search, includeClosed].join("|")}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter my tasks"
      >
        <div className="min-w-40 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search by title
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search my tasks" />
        </div>
        <div className="space-y-1">
          <label htmlFor="show" className="text-xs text-muted-foreground">
            Show
          </label>
          <NativeSelect id="show" name="show" defaultValue={includeClosed ? "all" : ""} className="w-auto">
            <option value="">Open tasks</option>
            <option value="all">All, including done and cancelled</option>
          </NativeSelect>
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

      {tasks.length === 0 ? (
        filtered ? (
          <EmptyState title="No tasks match these filters." testId="no-matching-tasks" />
        ) : (
          <EmptyState
            title="Nothing is assigned to you."
            testId="no-my-tasks"
            action={
              <Link href={`/${slug}/projects`} className={buttonVariants({ variant: "outline" })}>
                View projects
              </Link>
            }
          >
            Open tasks assigned to you appear here.
          </EmptyState>
        )
      ) : (
        <TaskList
          orgSlug={slug}
          tasks={tasks}
          today={new Date().toISOString().slice(0, 10)}
          from="my-tasks"
          showProject
          access={() => ({ manageTasks, readOnly: false })}
        />
      )}
    </div>
  );
}
