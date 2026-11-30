import Link from "next/link";

import type { TaskItem } from "@/server/projects/tasks";
import { TASK_STATUSES, type TaskStatus } from "@/server/rbac/projects";

import { formatDay, isOverdue, PriorityBadge, TaskStatusBadge } from "./badges";
import { TaskStatusControl } from "./task-forms";

/**
 * Statuses this viewer may choose for a task, for rendering the control.
 * Mirrors `canChangeTaskStatus`; the service applies the real rule on submit.
 */
export function selectableStatuses(task: TaskItem, viewer: { manageTasks: boolean; readOnly: boolean }): TaskStatus[] {
  if (viewer.readOnly) return [];
  if (viewer.manageTasks) return [...TASK_STATUSES];
  if (!task.mine || task.status === "CANCELLED") return [];
  return TASK_STATUSES.filter((status) => status !== "CANCELLED");
}

/** Rows of tasks, with a status control where the viewer may use one. */
export function TaskList({
  orgSlug,
  tasks,
  today,
  from,
  showProject = false,
  access,
}: {
  orgSlug: string;
  tasks: TaskItem[];
  /** The server's current day (YYYY-MM-DD), for marking overdue tasks. */
  today: string;
  from: "project" | "my-tasks";
  showProject?: boolean;
  access: (task: TaskItem) => { manageTasks: boolean; readOnly: boolean };
}) {
  return (
    <ul className="divide-y rounded-xl border bg-card" data-testid="task-list">
      {tasks.map((task) => {
        const statuses = selectableStatuses(task, access(task));
        const open = task.status !== "DONE" && task.status !== "CANCELLED";
        const overdue = open && isOverdue(task.dueDate, today);
        const href = `/${orgSlug}/projects/${task.projectId}/tasks/${task.id}`;

        return (
          <li key={task.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-testid="task-row" data-task-status={task.status}>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <Link href={href} className="truncate underline-offset-4 outline-none hover:underline focus-visible:underline">
                  {task.title}
                </Link>
                <TaskStatusBadge status={task.status} />
                <PriorityBadge priority={task.priority} />
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {showProject ? (
                  <>
                    <Link href={`/${orgSlug}/projects/${task.projectId}`} className="underline-offset-4 hover:underline">
                      {task.projectName}
                    </Link>{" "}
                    ·{" "}
                  </>
                ) : null}
                <span data-testid="task-assignee">{task.assignee ? task.assignee.name : "Unassigned"}</span>
                {task.dueDate ? (
                  <>
                    {" "}
                    ·{" "}
                    <span className={overdue ? "font-medium text-destructive" : undefined}>
                      {overdue ? "Overdue, was due" : "Due"} {formatDay(task.dueDate)}
                    </span>
                  </>
                ) : null}
              </p>
            </div>
            {statuses.length > 0 ? (
              <TaskStatusControl
                orgSlug={orgSlug}
                projectId={task.projectId}
                taskId={task.id}
                title={task.title}
                status={task.status}
                statuses={statuses}
                from={from}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
