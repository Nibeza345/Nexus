import type { Metadata } from "next";
import Link from "next/link";

import { ProjectForm } from "@/features/projects/components/project-forms";
import { PermissionDenied } from "@/features/projects/components/states";
import { listLeadCandidates } from "@/server/projects/projects";
import { canChooseProjectLead, canCreateProject } from "@/server/rbac/projects";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "New project" };

export default async function NewProjectPage({ params }: PageProps<"/[orgSlug]/projects/new">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const base = `/${context.organization.slug}/projects`;

  if (!canCreateProject(context.role)) {
    return (
      <PermissionDenied title="You cannot create projects" backHref={base} backLabel="Back to projects">
        Projects are created by owners, admins and managers. Ask one of them to create it and add you.
      </PermissionDenied>
    );
  }

  const leads = await listLeadCandidates(context);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header>
        <Link href={base} className="text-sm text-primary underline-offset-4 hover:underline">
          ← Projects
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">New project</h1>
      </header>
      <section className="rounded-xl border bg-card p-4 sm:p-5">
        <ProjectForm
          orgSlug={context.organization.slug}
          leads={leads}
          canChooseLead={canChooseProjectLead(context.role)}
          defaultLeadMemberId={leads.find((lead) => lead.memberId === context.membership.id)?.memberId}
          today={new Date().toISOString().slice(0, 10)}
        />
      </section>
    </div>
  );
}
