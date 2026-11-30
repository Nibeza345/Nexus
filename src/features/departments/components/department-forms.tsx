"use client";

import { useActionState, useState } from "react";
import { Loader2Icon } from "lucide-react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { Button } from "@/components/ui/button";
import { idleState } from "@/lib/form-state";
import { roleLabels, type Role } from "@/server/rbac/roles";

import { SelectField, TextareaField } from "../../projects/components/fields";
import {
  archiveDepartmentAction,
  createDepartmentAction,
  deleteDepartmentAction,
  restoreDepartmentAction,
  updateDepartmentAction,
  updateEmployeeProfileAction,
} from "../actions";

export interface ManagerChoice {
  memberId: string;
  name: string;
  role: Role;
}

export interface DepartmentFormValues {
  id: string;
  name: string;
  description: string | null;
  managerMemberId: string | null;
}

function Pending({ pending }: { pending: boolean }) {
  return pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null;
}

/**
 * Create or edit a department. Rendered only for owners and admins; the
 * service decides again on submit.
 */
export function DepartmentForm({
  orgSlug,
  department,
  managers,
}: {
  orgSlug: string;
  department?: DepartmentFormValues;
  managers: ManagerChoice[];
}) {
  const [state, action, pending] = useActionState(department ? updateDepartmentAction : createDepartmentAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate data-testid="department-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {department ? <input type="hidden" name="departmentId" value={department.id} /> : null}

      <Field
        name="name"
        label="Department name"
        required
        maxLength={80}
        defaultValue={state.values?.name ?? department?.name}
        hint="Unique in this organization. Capital letters do not make a different name."
        state={state}
      />
      <TextareaField
        name="description"
        label="Description"
        state={state}
        defaultValue={department?.description ?? ""}
        maxLength={2000}
        rows={3}
        hint="Optional. What this department does."
      />
      <SelectField
        name="managerMemberId"
        label="Department manager"
        state={state}
        defaultValue={department?.managerMemberId ?? ""}
        placeholder="No manager"
        options={managers.map((manager) => ({ value: manager.memberId, label: `${manager.name} (${roleLabels[manager.role]})` }))}
        hint="Optional. Shown on the department; it does not change what the person is allowed to do."
      />
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        {department ? "Save department" : "Create department"}
      </SubmitButton>
    </form>
  );
}

/**
 * Archive, restore and delete. Archive and delete ask for confirmation
 * first; both are refused by the server while anyone is assigned.
 */
export function DepartmentLifecycle({
  orgSlug,
  departmentId,
  archived,
  assignedCount,
}: {
  orgSlug: string;
  departmentId: string;
  archived: boolean;
  /** People assigned, whatever their status. */
  assignedCount: number;
}) {
  const [archiveState, archiveAction, archivePending] = useActionState(archived ? restoreDepartmentAction : archiveDepartmentAction, idleState);
  const [deleteState, deleteAction, deletePending] = useActionState(deleteDepartmentAction, idleState);
  const [confirming, setConfirming] = useState<"archive" | "delete" | null>(null);
  const error = [archiveState, deleteState].find((state) => state.status === "error")?.message;
  const hidden = (
    <>
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="departmentId" value={departmentId} />
    </>
  );
  const blocked = assignedCount > 0;

  return (
    <div className="space-y-3" data-testid="department-lifecycle">
      {blocked ? (
        <p className="text-sm text-muted-foreground" data-testid="department-not-empty">
          {assignedCount} {assignedCount === 1 ? "person is" : "people are"} assigned to this department. Move them to
          another department before archiving or deleting it. Nobody is moved automatically.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {archived
            ? "An archived department takes no members and no manager. Restore it to use it again."
            : "Archiving keeps the department and its history but takes it out of use. Deleting removes it; its history is kept in the activity log."}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <form action={archiveAction}>
          {hidden}
          {archived ? (
            <Button type="submit" variant="outline" disabled={archivePending}>
              <Pending pending={archivePending} />
              Restore department
            </Button>
          ) : confirming === "archive" ? (
            <span className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="destructive" disabled={archivePending}>
                <Pending pending={archivePending} />
                Confirm archive
              </Button>
              <Button type="button" variant="ghost" onClick={() => setConfirming(null)}>
                Cancel
              </Button>
            </span>
          ) : (
            <Button type="button" variant="outline" disabled={blocked} onClick={() => setConfirming("archive")}>
              Archive department
            </Button>
          )}
        </form>
        <form action={deleteAction}>
          {hidden}
          {confirming === "delete" ? (
            <span className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="destructive" disabled={deletePending}>
                <Pending pending={deletePending} />
                Confirm delete
              </Button>
              <Button type="button" variant="ghost" onClick={() => setConfirming(null)}>
                Cancel
              </Button>
            </span>
          ) : (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              disabled={blocked}
              onClick={() => setConfirming("delete")}
            >
              Delete department
            </Button>
          )}
        </form>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive" data-testid="department-lifecycle-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Job title and department for one employee. There is no role or status control here. */
export function EmployeeProfileForm({
  orgSlug,
  memberId,
  jobTitle,
  departmentId,
  departments,
}: {
  orgSlug: string;
  memberId: string;
  jobTitle: string | null;
  departmentId: string | null;
  departments: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(updateEmployeeProfileAction, idleState);

  return (
    <form action={action} className="space-y-4" noValidate data-testid="employee-profile-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="memberId" value={memberId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="jobTitle"
          label="Job title"
          maxLength={120}
          defaultValue={state.values?.jobTitle ?? jobTitle ?? ""}
          hint="Optional."
          state={state}
        />
        <SelectField
          name="departmentId"
          label="Department"
          state={state}
          defaultValue={departmentId ?? ""}
          placeholder="No department"
          options={departments.map((department) => ({ value: department.id, label: department.name }))}
          hint="Archived departments are not offered."
        />
      </div>
      <SubmitButton pending={pending} className="w-full sm:w-auto">
        Save work profile
      </SubmitButton>
    </form>
  );
}
