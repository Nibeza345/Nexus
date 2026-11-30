"use server";

import { fieldErrorsOf, type FormState } from "@/lib/form-state";
import {
  createDepartment,
  deleteDepartment,
  setDepartmentArchived,
  updateDepartment,
} from "@/server/departments/departments";
import { updateEmployeeProfile } from "@/server/employees/employees";
import { DomainError } from "@/server/errors";
import type { TenantContext } from "@/server/tenant/context";

import { failureState } from "../organizations/messages";
import { withNotice, type OrganizationNotice } from "../organizations/notices";
import { idSchema } from "../projects/schemas";
import { tenantAction, text } from "../tenant-action";
import { departmentSchema, employeeProfileSchema } from "./schemas";

/**
 * Department and work-profile Server Actions. All go through `tenantAction`:
 * session and membership first, then validation, then a service that
 * authorizes against current database state.
 *
 * Ids in the form (department, member) are only lookup keys: the services
 * resolve each inside the caller's organization. No organization id, role or
 * status is read from the form.
 */

const departmentsPath = (context: TenantContext) => `/${context.organization.slug}/departments`;
const departmentPath = (context: TenantContext, id: string) => `${departmentsPath(context)}/${id}`;
const done = (path: string, notice: OrganizationNotice) => ({ redirectTo: withNotice(path, notice) });
const invalidInput = (operation: string) => failureState(new DomainError("invalid", "invalid_input"), operation);

const id = (form: FormData, name: string): string | null => {
  const parsed = idSchema.safeParse(text(form, name));
  return parsed.success ? parsed.data : null;
};

const departmentValues = (form: FormData) => ({
  name: text(form, "name"),
  description: text(form, "description"),
  managerMemberId: text(form, "managerMemberId"),
});

/** A taken name is the user''s to fix: show it on the name field. */
function departmentFailure(error: unknown, operation: string, values: Record<string, string>): FormState {
  const state = failureState(error, operation);
  if (error instanceof DomainError && error.reason === "department_name_taken") {
    return { status: "error", code: error.reason, fieldErrors: { name: state.message ?? "" }, values };
  }
  return { ...state, values };
}

export async function createDepartmentAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "createDepartment", async (context) => {
    const values = departmentValues(form);
    const parsed = departmentSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };

    try {
      const department = await createDepartment(context, parsed.data);
      return done(departmentPath(context, department.id), "department-created");
    } catch (error) {
      if (error instanceof DomainError) return departmentFailure(error, "createDepartment", values);
      throw error;
    }
  });
}

export async function updateDepartmentAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateDepartment", async (context) => {
    const departmentId = id(form, "departmentId");
    if (!departmentId) return invalidInput("updateDepartment");
    const values = departmentValues(form);
    const parsed = departmentSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };

    try {
      await updateDepartment(context, departmentId, parsed.data);
      return done(departmentPath(context, departmentId), "department-saved");
    } catch (error) {
      if (error instanceof DomainError) return departmentFailure(error, "updateDepartment", values);
      throw error;
    }
  });
}

function archiveAction(archived: boolean) {
  const operation = archived ? "archiveDepartment" : "restoreDepartment";
  return (form: FormData) =>
    tenantAction(form, operation, async (context) => {
      const departmentId = id(form, "departmentId");
      if (!departmentId) return invalidInput(operation);
      await setDepartmentArchived(context, departmentId, archived);
      return done(departmentPath(context, departmentId), archived ? "department-archived" : "department-restored");
    });
}

export async function archiveDepartmentAction(_previous: FormState, form: FormData): Promise<FormState> {
  return archiveAction(true)(form);
}

export async function restoreDepartmentAction(_previous: FormState, form: FormData): Promise<FormState> {
  return archiveAction(false)(form);
}

export async function deleteDepartmentAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "deleteDepartment", async (context) => {
    const departmentId = id(form, "departmentId");
    if (!departmentId) return invalidInput("deleteDepartment");
    await deleteDepartment(context, departmentId);
    return done(departmentsPath(context), "department-deleted");
  });
}

/** Job title and department only. The form, the schema and the service have no role or status field. */
export async function updateEmployeeProfileAction(_previous: FormState, form: FormData): Promise<FormState> {
  return tenantAction(form, "updateEmployeeProfile", async (context) => {
    const memberId = id(form, "memberId");
    if (!memberId) return invalidInput("updateEmployeeProfile");
    const values = { jobTitle: text(form, "jobTitle"), departmentId: text(form, "departmentId") };
    const parsed = employeeProfileSchema.safeParse(values);
    if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsOf(parsed.error), values };

    try {
      await updateEmployeeProfile(context, memberId, parsed.data);
      return done(`/${context.organization.slug}/employees/${memberId}`, "employee-saved");
    } catch (error) {
      if (error instanceof DomainError) return { ...failureState(error, "updateEmployeeProfile"), values };
      throw error;
    }
  });
}