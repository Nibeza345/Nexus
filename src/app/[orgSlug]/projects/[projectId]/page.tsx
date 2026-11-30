import type { Metadata } from "next";
import Link from "next/link";

import { NativeSelect } from "@/components/forms/native-select";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/features/auth/components/auth-card";
import { RoleBadge, StatusBadge } from "@/features/organizations/components/badges";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { ArchivedBadge, formatDay, ProjectStatusBadge } from "@/features/projects/components/badges";
import {
  AddProjectMemberForm,
  ArchiveProjectControl,
  RemoveProjectMemberButton,
} from "@/features/projects/components/project-forms";
import { EmptyState, oneOf, orNotFound, queryText } from "@/features/projects/components/states";
import { TaskForm } from "@/features/projects/components/task-forms";
import { TaskList } from "@/features/projects/components/task-list";
import { getProject, listProjectCandidates } from "@/server/projects/projects";
import { listAssignees, listTasks } from "@/server/projects/tasks";
import { TASK_PRIORITIES, TASK_STATUSES, taskPriorityLabels, taskStatusLabels } from "@/server/rbac/projects";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Project" };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "?";

export default async function ProjectPage({ params, searchParams }: PageProps<"/[orgSlug]/projects/[projectId]">) {
  const { orgSlug, projectId } = await params;
  const context = await requireTenant(orgSlug);
  // Not found covers: no such project, another organization's, or one the viewer is not on.
  const project = await orNotFound(getProject(context, projectId));
  const query = await searchParams;

  const status = oneOf(query.status, TASK_STATUSES);
  const priority = oneOf(query.priority, TASK_PRIORITIES);
  const search = queryText(query.q);
  const assignee = queryText(query.assignee) || undefined;
  const filtered = Boolean(status || priority || search || assignee);
  const { access } = project;

  const [tasks, assignees, candidates] = await Promise.all([
    listTasks(context, project.id, { status, priority, search, assignee }),
    listAssignees(context, project.id),
    access.manageMembers ? listProjectCandidates(context, project.id) : [],
  ]);

  const slug = context.organization.slug;
  const base = `/${slug}/projects/${project.id}`;
  const notice = organizationNoticeFor(query.notice);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-8">
      {notice ? <Notice>{notice}</Notice> : null}

      <header className="space-y-3">
        <Link href={`/${slug}/projects`} className="text-sm text-primary underline-offset-4 hover:underline">
          ← Projects
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
              <span className="break-words">{project.name}</span>
              <ProjectStatusBadge status={project.status} />
              {project.archived ? <ArchivedBadge /> : null}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Lead <span className="text-foreground" data-testid="project-lead">{project.lead.name}</span> · Started{" "}
              {formatDay(project.startDate)}
              {project.dueDate ? ` · Due ${formatDay(project.dueDate)}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-start gap-2">
            {access.edit ? (
              <Link href={`${base}/edit`} className={buttonVariants({ variant: "outline" })}>
                Edit project
              </Link>
            ) : null}
            {access.archive || access.restore ? (
              <ArchiveProjectControl orgSlug={slug} projectId={project.id} archived={project.archived} />
            ) : null}
          </div>
        </div>
        {project.archived ? (
          <Notice tone="warning">
            This project is archived. Nothing in it can be changed until an owner or admin restores it.
          </Notice>
        ) : null}
        {project.description ? (
          <p className="max-w-3xl text-sm whitespace-pre-wrap text-muted-foreground" data-testid="project-description">
            {project.description}
          </p>
        ) : null}
      </header>

      <section aria-labelledby="tasks-heading" className="space-y-3">
        <h2 id="tasks-heading" className="text-base font-semibold">
          Tasks
        </h2>

        <form
          // Keyed on the current filters so the inputs are rebuilt when the URL changes.
          key={[search, status, priority, assignee].join("|")}
          method="get"
          action={base}
          className="flex flex-wrap items-end gap-2"
          role="search"
          aria-label="Filter tasks"
        >
          <div className="min-w-40 flex-1 space-y-1">
            <label htmlFor="q" className="text-xs text-muted-foreground">
              Search by title
            </label>
            <Input id="q" name="q" type="search" defaultValue={search} placeholder="Search tasks" />
          </div>
          <div className="space-y-1">
            <label htmlFor="filter-status" className="text-xs text-muted-foreground">
              Status
            </label>
            <NativeSelect id="filter-status" name="status" defaultValue={status ?? ""} className="w-auto">
              <option value="">Any status</option>
              {TASK_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {taskStatusLabels[value]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="filter-priority" className="text-xs text-muted-foreground">
              Priority
            </label>
            <NativeSelect id="filter-priority" name="priority" defaultValue={priority ?? ""} className="w-auto">
              <option value="">Any priority</option>
              {TASK_PRIORITIES.map((value) => (
                <option key={value} value={value}>
                  {taskPriorityLabels[value]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="filter-assignee" className="text-xs text-muted-foreground">
              Assignee
            </label>
            <NativeSelect id="filter-assignee" name="assignee" defaultValue={assignee ?? ""} className="w-auto">
              <option value="">Anyone</option>
              <option value="me">Assigned to me</option>
              <option value="unassigned">Unassigned</option>
              {assignees.map((option) => (
                <option key={option.memberId} value={option.memberId}>
                  {option.name}
                </option>
              ))}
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
            <EmptyState title="No tasks yet." testId="no-tasks">
              {access.manageTasks ? "Add the first one below." : "Tasks appear here when a manager adds them."}
            </EmptyState>
          )
        ) : (
          <TaskList
            orgSlug={slug}
            tasks={tasks}
            today={today}
            from="project"
            access={() => ({ manageTasks: access.manageTasks, readOnly: project.archived })}
          />
        )}

        {access.manageTasks ? (
          <div className="rounded-xl border bg-card p-4 sm:p-5">
            <h3 className="mb-4 text-sm font-semibold">Add a task</h3>
            <TaskForm orgSlug={slug} projectId={project.id} assignees={assignees} />
          </div>
        ) : null}
      </section>

      <section aria-labelledby="project-members-heading" className="space-y-3">
        <h2 id="project-members-heading" className="text-base font-semibold">
          People on this project
        </h2>
        <ul className="divide-y rounded-xl border bg-card" data-testid="project-member-list">
          {project.members.map((member) => (
            <li key={member.memberId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-testid="project-member-row">
              <Avatar>
                <AvatarFallback>{initials(member.name)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <span className="truncate">{member.name}</span>
                  {member.isLead ? <Badge variant="secondary">Lead</Badge> : null}
                  <RoleBadge role={member.role} />
                  <StatusBadge status={member.status} />
                </p>
                <p className="truncate text-xs text-muted-foreground">{member.email}</p>
              </div>
              {/* The lead cannot be removed; another lead has to be chosen first. */}
              {access.manageMembers && !member.isLead ? (
                <RemoveProjectMemberButton orgSlug={slug} projectId={project.id} memberId={member.memberId} name={member.name} />
              ) : null}
            </li>
          ))}
        </ul>
        {access.manageMembers ? (
          <AddProjectMemberForm orgSlug={slug} projectId={project.id} candidates={candidates} />
        ) : null}
      </section>
    </div>
  );
}
