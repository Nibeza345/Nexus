import type { Metadata } from "next";
import Link from "next/link";

import { Notice } from "@/features/auth/components/auth-card";
import { formatDay, PriorityBadge, TaskStatusBadge } from "@/features/projects/components/badges";
import { orNotFound } from "@/features/projects/components/states";
import { TaskForm, TaskStatusControl } from "@/features/projects/components/task-forms";
import { selectableStatuses } from "@/features/projects/components/task-list";
import { getProject } from "@/server/projects/projects";
import { getTask, listAssignees } from "@/server/projects/tasks";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Task" };

const timestamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function TaskPage({ params }: PageProps<"/[orgSlug]/projects/[projectId]/tasks/[taskId]">) {
  const { orgSlug, projectId, taskId } = await params;
  const context = await requireTenant(orgSlug);
  // The task is reached through its project: both must be visible to the viewer.
  const project = await orNotFound(getProject(context, projectId));
  const task = await orNotFound(getTask(context, project.id, taskId));

  const slug = context.organization.slug;
  const back = `/${slug}/projects/${project.id}`;
  const { manageTasks } = project.access;
  const statuses = selectableStatuses(task, { manageTasks, readOnly: project.archived });

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header className="space-y-2">
        <Link href={back} className="text-sm text-primary underline-offset-4 hover:underline">
          ← {project.name}
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight">
          <span className="break-words">{task.title}</span>
          <TaskStatusBadge status={task.status} />
          <PriorityBadge priority={task.priority} />
        </h1>
        <p className="text-sm text-muted-foreground">
          {task.assignee ? `Assigned to ${task.assignee.name}` : "Unassigned"}
          {task.dueDate ? ` · Due ${formatDay(task.dueDate)}` : ""} · Created by {task.createdByName} on{" "}
          {timestamp.format(task.createdAt)} UTC · Updated {timestamp.format(task.updatedAt)} UTC
        </p>
      </header>

      {project.archived ? (
        <Notice tone="warning">This task belongs to an archived project and cannot be changed.</Notice>
      ) : null}

      {manageTasks ? (
        <section className="rounded-xl border bg-card p-4 sm:p-5" aria-label="Edit task">
          <TaskForm
            orgSlug={slug}
            projectId={project.id}
            assignees={await listAssignees(context, project.id)}
            task={{
              id: task.id,
              title: task.title,
              description: task.description,
              status: task.status,
              priority: task.priority,
              dueDate: task.dueDate,
              assigneeMemberId: task.assignee?.memberId ?? null,
            }}
          />
        </section>
      ) : (
        <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5" data-testid="task-read-only">
          <p className="text-sm whitespace-pre-wrap">
            {task.description ?? <span className="text-muted-foreground">No description.</span>}
          </p>
          {statuses.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="text-sm text-muted-foreground">This task is assigned to you. You can update its status.</p>
              <TaskStatusControl
                orgSlug={slug}
                projectId={project.id}
                taskId={task.id}
                title={task.title}
                status={task.status}
                statuses={statuses}
                from="project"
              />
            </div>
          ) : (
            <p className="border-t pt-4 text-sm text-muted-foreground" data-testid="task-no-actions">
              {project.archived
                ? "Archived projects are read-only."
                : "Only the assignee and the project's managers can change this task."}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
