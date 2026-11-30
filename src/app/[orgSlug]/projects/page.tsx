import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/features/auth/components/auth-card";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { ArchivedBadge, formatDay, ProjectStatusBadge } from "@/features/projects/components/badges";
import { EmptyState, oneOf, queryText } from "@/features/projects/components/states";
import { listProjects } from "@/server/projects/projects";
import { canCreateProject, PROJECT_STATUSES, projectStatusLabels, seesAllProjects } from "@/server/rbac/projects";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Projects" };

export default async function ProjectsPage({ params, searchParams }: PageProps<"/[orgSlug]/projects">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const query = await searchParams;
  const status = oneOf(query.status, PROJECT_STATUSES);
  const archived = oneOf(query.show, ["archived"] as const) === "archived";
  const search = queryText(query.q);
  const projects = await listProjects(context, { status, archived, search });

  const base = `/${context.organization.slug}/projects`;
  const filtered = Boolean(status || search || archived);
  const mayCreate = canCreateProject(context.role);
  const notice = organizationNoticeFor(query.notice);

  return (
    <div className="space-y-6">
      {notice ? <Notice>{notice}</Notice> : null}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {seesAllProjects(context.role)
              ? "Every project in this organization."
              : "Projects you lead or are a member of."}
          </p>
        </div>
        {mayCreate ? (
          <Link href={`${base}/new`} className={buttonVariants()}>
            New project
          </Link>
        ) : null}
      </header>

      {/* A plain GET form: filters live in the URL and work without JavaScript. */}
      {/* Keyed on the current filters: the inputs are uncontrolled, so without a
          key a client-side navigation (such as Clear) would leave them showing,
          and resubmitting, the previous choices. */}
      <form
        key={[search, status, archived].join("|")}
        method="get"
        action={base}
        className="flex flex-wrap items-end gap-2"
        role="search"
        aria-label="Filter projects"
      >
        <div className="min-w-40 flex-1 space-y-1">
          <label htmlFor="q" className="text-xs text-muted-foreground">
            Search by name
          </label>
          <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search projects" />
        </div>
        <div className="space-y-1">
          <label htmlFor="status" className="text-xs text-muted-foreground">
            Status
          </label>
          <NativeSelect id="status" name="status" defaultValue={status ?? ""} className="w-auto">
            <option value="">Any status</option>
            {PROJECT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {projectStatusLabels[value]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor="show" className="text-xs text-muted-foreground">
            Show
          </label>
          <NativeSelect id="show" name="show" defaultValue={archived ? "archived" : ""} className="w-auto">
            <option value="">Current projects</option>
            <option value="archived">Archived projects</option>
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

      {projects.length === 0 ? (
        filtered ? (
          <EmptyState title="No projects match these filters." testId="no-matching-projects">
            Try a different search, status, or switch between current and archived projects.
          </EmptyState>
        ) : (
          <EmptyState
            title={mayCreate ? "No projects yet." : "You are not on any project yet."}
            testId="no-projects"
            action={
              mayCreate ? (
                <Link href={`${base}/new`} className={buttonVariants()}>
                  Create the first project
                </Link>
              ) : undefined
            }
          >
            {mayCreate
              ? "Projects group tasks and the people working on them."
              : "A manager or admin adds people to projects. Projects you are added to appear here."}
          </EmptyState>
        )
      ) : (
        <ul className="divide-y rounded-xl border bg-card" data-testid="project-list">
          {projects.map((project) => (
            <li key={project.id} data-testid="project-row">
              <Link
                href={`${base}/${project.id}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span className="truncate">{project.name}</span>
                    <ProjectStatusBadge status={project.status} />
                    {project.archived ? <ArchivedBadge /> : null}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Lead {project.leadName} · {project.memberCount} {project.memberCount === 1 ? "member" : "members"} ·{" "}
                    {project.dueDate ? `Due ${formatDay(project.dueDate)}` : `Started ${formatDay(project.startDate)}`}
                  </p>
                </div>
                <p className="text-xs text-muted-foreground tabular">
                  <span className="font-medium text-foreground" data-testid="open-task-count">
                    {project.openTaskCount}
                  </span>{" "}
                  open of {project.taskCount} {project.taskCount === 1 ? "task" : "tasks"}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
