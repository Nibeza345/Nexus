"use client";

import { useActionState } from "react";
import { Loader2Icon } from "lucide-react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { NativeSelect } from "@/components/forms/native-select";
import { Button } from "@/components/ui/button";
import { idleState } from "@/lib/form-state";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
  taskPriorityLabels,
  taskStatusLabels,
  type TaskPriority,
  type TaskStatus,
} from "@/server/rbac/projects";

import { createTaskAction, setTaskStatusAction, updateTaskAction } from "../actions";
import { SelectField, TextareaField } from "./fields";

export interface AssigneeChoice {
  memberId: string;
  name: string;
}

export interface TaskFormValues {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  assigneeMemberId: string | null;
}

/** Create or edit a task. Only people on the project are offered as assignees. */
export function TaskForm({
  orgSlug,
  projectId,
  task,
  assignees,
}: {
  orgSlug: string;
  projectId: string;
  task?: TaskFormValues;
  assignees: AssigneeChoice[];
}) {
  const [state, action, pending] = useActionState(task ? updateTaskAction : createTaskAction, idleState);
  // Someone who was assigned and has since become inactive stays selectable
  // as the current value, so saving other fields does not silently unassign.
  const current =
    task?.assigneeMemberId && !assignees.some((assignee) => assignee.memberId === task.assigneeMemberId)
      ? [{ value: task.assigneeMemberId, label: "Current assignee (no longer active)" }]
      : [];

  return (
    <form action={action} className="space-y-4" noValidate data-testid="task-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="projectId" value={projectId} />
      {task ? <input type="hidden" name="taskId" value={task.id} /> : null}

      <Field name="title" label="Title" required maxLength={200} defaultValue={state.values?.title ?? task?.title} state={state} />
      <TextareaField name="description" label="Description" state={state} defaultValue={task?.description ?? ""} maxLength={4000} rows={3} hint="Optional." />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          name="priority"
          label="Priority"
          state={state}
          defaultValue={task?.priority ?? "MEDIUM"}
          options={TASK_PRIORITIES.map((priority) => ({ value: priority, label: taskPriorityLabels[priority] }))}
          required
        />
        <Field name="dueDate" label="Due date" type="date" hint="Optional." defaultValue={state.values?.dueDate ?? task?.dueDate ?? ""} state={state} />
        <SelectField
          name="assigneeMemberId"
          label="Assignee"
          state={state}
          defaultValue={task?.assigneeMemberId ?? ""}
          placeholder="Unassigned"
          options={[...current, ...assignees.map((assignee) => ({ value: assignee.memberId, label: assignee.name }))]}
          hint="Someone on this project."
        />
        {task ? (
          <SelectField
            name="status"
            label="Status"
            state={state}
            defaultValue={task.status}
            options={TASK_STATUSES.map((status) => ({ value: status, label: taskStatusLabels[status] }))}
            required
          />
        ) : null}
      </div>
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        {task ? "Save task" : "Add task"}
      </SubmitButton>
    </form>
  );
}

/**
 * Change a task's status from a list. `statuses` is what the server says
 * this viewer may choose for this task; the service checks again.
 */
export function TaskStatusControl({
  orgSlug,
  projectId,
  taskId,
  title,
  status,
  statuses,
  from,
}: {
  orgSlug: string;
  projectId: string;
  taskId: string;
  title: string;
  status: TaskStatus;
  statuses: TaskStatus[];
  from: "project" | "my-tasks";
}) {
  const [state, action, pending] = useActionState(setTaskStatusAction, idleState);

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="from" value={from} />
      <div className="flex items-center gap-1.5">
        <NativeSelect name="status" defaultValue={status} aria-label={`Status of ${title}`} className="h-7 w-auto">
          {statuses.map((option) => (
            <option key={option} value={option}>
              {taskStatusLabels[option]}
            </option>
          ))}
        </NativeSelect>
        <Button type="submit" size="sm" variant="outline" disabled={pending} aria-label={`Update status of ${title}`}>
          {pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null}
          Update
        </Button>
      </div>
      {state.status === "error" ? (
        <p role="alert" className="text-xs text-destructive" data-testid="task-status-error">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
