"use client";

import { useActionState, useState } from "react";
import { Loader2Icon } from "lucide-react";

import { Field, FormMessage, SubmitButton } from "@/components/forms/form-controls";
import { NativeSelect } from "@/components/forms/native-select";
import { Button } from "@/components/ui/button";
import { idleState } from "@/lib/form-state";
import { PROJECT_STATUSES, projectStatusLabels, type ProjectStatus } from "@/server/rbac/projects";
import { roleLabels, type Role } from "@/server/rbac/roles";

import {
  addProjectMemberAction,
  archiveProjectAction,
  createProjectAction,
  removeProjectMemberAction,
  restoreProjectAction,
  updateProjectAction,
} from "../actions";
import { SelectField, TextareaField } from "./fields";

export interface MemberChoice {
  memberId: string;
  name: string;
  role: Role;
}

export interface ProjectFormValues {
  id: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  startDate: string;
  dueDate: string | null;
  leadMemberId: string;
}

function Pending({ pending }: { pending: boolean }) {
  return pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : null;
}

/**
 * Create or edit a project. `leads` and `canChooseLead` come from the
 * server's reading of the viewer's role; the service decides again on submit.
 */
export function ProjectForm({
  orgSlug,
  project,
  leads,
  canChooseLead,
  defaultLeadMemberId,
  today,
}: {
  orgSlug: string;
  project?: ProjectFormValues;
  leads: MemberChoice[];
  canChooseLead: boolean;
  /** Preselected lead for a new project: the person creating it, if eligible. */
  defaultLeadMemberId?: string;
  /** Default start date for a new project (the server's current day). */
  today: string;
}) {
  const [state, action, pending] = useActionState(project ? updateProjectAction : createProjectAction, idleState);
  const onlyLead = leads.length === 1 ? leads[0] : undefined;

  return (
    <form action={action} className="space-y-4" noValidate data-testid="project-form">
      <FormMessage state={state} />
      <input type="hidden" name="orgSlug" value={orgSlug} />
      {project ? <input type="hidden" name="projectId" value={project.id} /> : null}

      <Field name="name" label="Project name" required maxLength={120} defaultValue={state.values?.name ?? project?.name} state={state} />
      <TextareaField
        name="description"
        label="Description"
        state={state}
        defaultValue={project?.description ?? ""}
        maxLength={4000}
        hint="Optional. What this project is for."
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField
          name="status"
          label="Status"
          state={state}
          defaultValue={project?.status ?? "PLANNED"}
          options={PROJECT_STATUSES.map((status) => ({ value: status, label: projectStatusLabels[status] }))}
          required
        />
        <Field name="startDate" label="Start date" type="date" required defaultValue={state.values?.startDate ?? project?.startDate ?? today} state={state} />
        <Field name="dueDate" label="Due date" type="date" hint="Optional." defaultValue={state.values?.dueDate ?? project?.dueDate ?? ""} state={state} />
      </div>

      {canChooseLead ? (
        <SelectField
          name="leadMemberId"
          label="Project lead"
          state={state}
          defaultValue={project?.leadMemberId ?? defaultLeadMemberId}
          placeholder="Choose a lead…"
          options={leads.map((lead) => ({ value: lead.memberId, label: `${lead.name} (${roleLabels[lead.role]})` }))}
          hint="A manager, admin or owner. The lead is always on the project."
          required
        />
      ) : (
        <>
          {/* A manager leads the projects they create and cannot hand them on. */}
          <input type="hidden" name="leadMemberId" value={project?.leadMemberId ?? onlyLead?.memberId ?? ""} />
          <p className="text-sm text-muted-foreground" data-testid="lead-fixed">
            {project ? "Only an owner or admin can change the project lead." : "You will be the project lead."}
          </p>
        </>
      )}

      <SubmitButton pending={pending} className="w-full sm:w-auto">
        {project ? "Save project" : "Create project"}
      </SubmitButton>
    </form>
  );
}

/** Archive (with a confirmation step) or restore. */
export function ArchiveProjectControl({ orgSlug, projectId, archived }: { orgSlug: string; projectId: string; archived: boolean }) {
  const [state, action, pending] = useActionState(archived ? restoreProjectAction : archiveProjectAction, idleState);
  const [confirming, setConfirming] = useState(false);

  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="projectId" value={projectId} />
      {archived ? (
        <Button type="submit" variant="outline" disabled={pending}>
          <Pending pending={pending} />
          Restore project
        </Button>
      ) : confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="destructive" disabled={pending}>
            <Pending pending={pending} />
            Confirm archive
          </Button>
          <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" onClick={() => setConfirming(true)}>
          Archive project
        </Button>
      )}
      {state.status === "error" ? (
        <p role="alert" className="text-xs text-destructive" data-testid="archive-error">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

export function AddProjectMemberForm({ orgSlug, projectId, candidates }: { orgSlug: string; projectId: string; candidates: MemberChoice[] }) {
  const [state, action, pending] = useActionState(addProjectMemberAction, idleState);

  if (candidates.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="no-candidates">
        Everyone active in the organization is already on this project.
      </p>
    );
  }
  return (
    <form action={action} className="space-y-2" data-testid="add-project-member">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="projectId" value={projectId} />
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect name="memberId" defaultValue="" required aria-label="Person to add" className="w-auto min-w-48 flex-1 sm:flex-none">
          <option value="" disabled>
            Choose a person…
          </option>
          {candidates.map((candidate) => (
            <option key={candidate.memberId} value={candidate.memberId}>
              {candidate.name} ({roleLabels[candidate.role]})
            </option>
          ))}
        </NativeSelect>
        <Button type="submit" variant="outline" disabled={pending}>
          <Pending pending={pending} />
          Add to project
        </Button>
      </div>
      {state.status === "error" ? (
        <p role="alert" className="text-xs text-destructive" data-testid="project-member-error">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

export function RemoveProjectMemberButton({
  orgSlug,
  projectId,
  memberId,
  name,
}: {
  orgSlug: string;
  projectId: string;
  memberId: string;
  name: string;
}) {
  const [state, action, pending] = useActionState(removeProjectMemberAction, idleState);
  const [confirming, setConfirming] = useState(false);

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="orgSlug" value={orgSlug} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="memberId" value={memberId} />
      {confirming ? (
        <div className="flex items-center gap-1.5">
          <Button type="submit" size="sm" variant="destructive" disabled={pending} aria-label={`Confirm removing ${name} from the project`}>
            <Pending pending={pending} />
            Confirm
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          aria-label={`Remove ${name} from the project`}
          onClick={() => setConfirming(true)}
        >
          Remove
        </Button>
      )}
      {state.status === "error" ? (
        <p role="alert" className="text-xs text-destructive" data-testid="project-member-error">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
