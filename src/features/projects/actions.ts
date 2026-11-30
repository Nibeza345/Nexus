"use server";

import { fieldErrorsOf, type FormState } from "@/lib/form-state";
import { DomainError } from "@/server/errors";
import {
  addProjectMember,
  createProject,
  removeProjectMember,
  setProjectArchived,
  updateProject,
} from "@/server/projects/projects";
import { createTask, setTaskStatus, updateTask } from "@/server/projects/tasks";
import type { TenantContext } from "@/server/tenant/context";

import { failureState } from "../organizations/messages";
import { withNotice, type OrganizationNotice } from "../organizations/notices";
import { tenantAction, text } from "../tenant-action";
import { idSchema, projectSchema, taskSchema, taskStatusSchema } from "./schemas";

/**
 * Project and task Server Actions. All go through `tenantAction`: session
 * and membership first, then validation, then a service that authorizes
 * against current database state.
 *
 * Ids in the form (project, task, member) are only lookup keys. The services
 * resolve each of them inside the caller's organization and inside the
 * project the caller may see, so an id from anywhere else is "not found".
 */

const projectsPath = (context: TenantContext) => `/${context.organization.slug}/projects`;
const projectPath = (context: TenantContext, projectId: string) => `${projectsPath(context)}/${projectId}`;
const done = (path: string, notice: OrganizationNotice) => ({ redirectTo: withNotice(path, notice) });
const invalidInput = (operation: string) => failureState(new DomainError("invalid", "invalid_input"), operation);

/** An id from the form, or null when it is not a UUID. */
const id = (form: FormData, name: string): string | null => {
  const parsed = idSchema.safeParse(text(form, name));
  return parsed.success ? parsed.data : null;
};

const projectValues = (form: FormData) => ({
  name: text(form, "name"),
  description: text(form, "description"),
  status: text(form, "status"),
  startDate: text(form, "startDate"),
  dueDate: text(form, "dueDate"),
  leadMemberId: text(form, "leadMemberId"),
});

const taskValues = (form: FormData) => ({
  title: text(form, "title"),
  description: text(form, "description"),
  priority: text(form, "priority"),
  dueDate: text(form, "dueDate"),
  assigneeMemberId: text(form, "assigneeMemberId"),
});

export async function createProjectAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "createProject", async (context) => {
    const values = projectValues(form);
    const parsed = projectSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };

    try {
      const project = await createProject(context, parsed.data);
      return done(projectPath(context, project.id), "project-created");
    } catch (error) {
      if (error instanceof DomainError) return { ...failureState(error, "createProject"), values };
      throw error;
    }
  });
}

export async function updateProjectAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateProject", async (context) => {
    const projectId = id(form, "projectId");
    if (!projectId) return invalidInput("updateProject");
    const values = projectValues(form);
    const parsed = projectSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };

    try {
      await updateProject(context, projectId, parsed.data);
      return done(projectPath(context, projectId), "project-saved");
    } catch (error) {
      if (error instanceof DomainError) return { ...failureState(error, "updateProject"), values };
      throw error;
    }
  });
}

function archiveAction(archived: boolean) {
  const operation = archived ? "archiveProject" : "restoreProject";
  return (form: FormData) =>
    tenantAction(form, operation, async (context) => {
      const projectId = id(form, "projectId");
      if (!projectId) return invalidInput(operation);
      await setProjectArchived(context, projectId, archived);
      return done(projectPath(context, projectId), archived ? "project-archived" : "project-restored");
    });
}

export async function archiveProjectAction(_previous: FormState, form: FormData): Promise<FormState> {
  return archiveAction(true)(form);
}

export async function restoreProjectAction(_previous: FormState, form: FormData): Promise<FormState> {
  return archiveAction(false)(form);
}

export async function addProjectMemberAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "addProjectMember", async (context) => {
    const [projectId, memberId] = [id(form, "projectId"), id(form, "memberId")];
    if (!projectId || !memberId) return invalidInput("addProjectMember");
    await addProjectMember(context, projectId, memberId);
    return done(projectPath(context, projectId), "project-member-added");
  });
}

export async function removeProjectMemberAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "removeProjectMember", async (context) => {
    const [projectId, memberId] = [id(form, "projectId"), id(form, "memberId")];
    if (!projectId || !memberId) return invalidInput("removeProjectMember");
    await removeProjectMember(context, projectId, memberId);
    return done(projectPath(context, projectId), "project-member-removed");
  });
}

export async function createTaskAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "createTask", async (context) => {
    const projectId = id(form, "projectId");
    if (!projectId) return invalidInput("createTask");
    const values = taskValues(form);
    const parsed = taskSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };

    try {
      await createTask(context, projectId, parsed.data);
      return done(projectPath(context, projectId), "task-created");
    } catch (error) {
      if (error instanceof DomainError) return { ...failureState(error, "createTask"), values };
      throw error;
    }
  });
}

export async function updateTaskAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateTask", async (context) => {
    const [projectId, taskId] = [id(form, "projectId"), id(form, "taskId")];
    if (!projectId || !taskId) return invalidInput("updateTask");
    const values = { ...taskValues(form), status: text(form, "status") };
    const parsed = taskSchema.safeParse(values);
    const status = taskStatusSchema.safeParse(values.status);
    if (!parsed.success || !status.success) {
      return {
        status: "error",
        fieldErrors: {
          ...(parsed.success ? {} : fieldErrorsOf(parsed.error)),
          ...(status.success ? {} : { status: "Choose a status." }),
        },
        values,
      };
    }

    try {
      await updateTask(context, projectId, taskId, { ...parsed.data, status: status.data });
      return done(projectPath(context, projectId), "task-saved");
    } catch (error) {
      if (error instanceof DomainError) return { ...failureState(error, "updateTask"), values };
      throw error;
    }
  });
}

/** Status change from a list row. Returns to the list it was submitted from. */
export async function setTaskStatusAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "setTaskStatus", async (context) => {
    const [projectId, taskId] = [id(form, "projectId"), id(form, "taskId")];
    const status = taskStatusSchema.safeParse(text(form, "status"));
    if (!projectId || !taskId || !status.success) return invalidInput("setTaskStatus");

    await setTaskStatus(context, projectId, taskId, status.data);
    // The destination is chosen from two fixed paths, never taken from the form.
    const back = text(form, "from") === "my-tasks" ? `/${context.organization.slug}/tasks` : projectPath(context, projectId);
    return done(back, "task-status-changed");
  });
}
