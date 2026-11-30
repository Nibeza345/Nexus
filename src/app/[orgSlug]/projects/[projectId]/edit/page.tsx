import type { Metadata } from "next";
import Link from "next/link";

import { ProjectForm } from "@/features/projects/components/project-forms";
import { orNotFound, PermissionDenied } from "@/features/projects/components/states";
import { getProject, listLeadCandidates } from "@/server/projects/projects";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Edit project" };

export default async function EditProjectPage({ params }: PageProps<"/[orgSlug]/projects/[projectId]/edit">) {
  const { orgSlug, projectId } = await params;
  const context = await requireTenant(orgSlug);
  // Not found covers: no such project, another organization's, or one the viewer is not on.
  const project = await orNotFound(getProject(context, projectId));
  const back = `/${context.organization.slug}/projects/${project.id}`;

  if (!project.access.edit) {
    return (
      <PermissionDenied title="You cannot edit this project" backHref={back} backLabel="Back to the project">
        {project.archived
          ? "This project is archived and read-only. An owner or admin can restore it."
          : "Project details are edited by the project lead, admins and owners."}
      </PermissionDenied>
    );
  }

  // The lead choice is only offered to those who may change it.
  const leads = project.access.changeLead ? await listLeadCandidates(context) : [];
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header>
        <Link href={back} className="text-sm text-primary underline-offset-4 hover:underline">
          ← {project.name}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Edit project</h1>
      </header>
      <section className="rounded-xl border bg-card p-4 sm:p-5">
        <ProjectForm
          orgSlug={context.organization.slug}
          project={{
            id: project.id,
            name: project.name,
            description: project.description,
            status: project.status,
            startDate: project.startDate,
            dueDate: project.dueDate,
            leadMemberId: project.lead.memberId,
          }}
          leads={leads}
          canChooseLead={project.access.changeLead}
          today={project.startDate}
        />
      </section>
    </div>
  );
}
