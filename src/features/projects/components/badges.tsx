import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  projectStatusLabels,
  taskPriorityLabels,
  taskStatusLabels,
  type ProjectStatus,
  type TaskPriority,
  type TaskStatus,
} from "@/server/rbac/projects";

/**
 * Status and priority are always shown as text, with colour as a second
 * cue: nothing here depends on telling colours apart.
 */

const neutral = "";
const info = "border-info/25 bg-info/10 text-info";
const success = "border-success/25 bg-success/10 text-success";
const warning = "border-warning/30 bg-warning/10 text-warning";
const danger = "border-destructive/25 bg-destructive/10 text-destructive";
const muted = "text-muted-foreground";

const projectStyles: Record<ProjectStatus, string> = {
  PLANNED: neutral,
  ACTIVE: info,
  ON_HOLD: warning,
  COMPLETED: success,
};

const taskStyles: Record<TaskStatus, string> = {
  TODO: neutral,
  IN_PROGRESS: info,
  IN_REVIEW: warning,
  DONE: success,
  CANCELLED: muted,
};

const priorityStyles: Record<TaskPriority, string> = {
  LOW: muted,
  MEDIUM: neutral,
  HIGH: warning,
  URGENT: danger,
};

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return (
    <Badge variant="outline" className={projectStyles[status]} data-status={status}>
      {projectStatusLabels[status]}
    </Badge>
  );
}

export function ArchivedBadge() {
  return (
    <Badge variant="outline" className={muted} data-testid="archived-badge">
      Archived
    </Badge>
  );
}

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return (
    <Badge variant="outline" className={cn(taskStyles[status], status === "CANCELLED" && "line-through")} data-status={status}>
      {taskStatusLabels[status]}
    </Badge>
  );
}

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return (
    <Badge variant="outline" className={priorityStyles[priority]} data-priority={priority}>
      <span className="sr-only">Priority: </span>
      {taskPriorityLabels[priority]}
    </Badge>
  );
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

/** A stored calendar date (YYYY-MM-DD), formatted without shifting it by time zone. */
export const formatDay = (day: string): string => dateFormat.format(new Date(`${day}T00:00:00.000Z`));

/** Whether a due date has passed, by calendar day in UTC. */
export const isOverdue = (day: string | null, today: string): boolean => day !== null && day < today;
