import type { Metadata } from "next";
import { LockIcon } from "lucide-react";

import { Notice } from "@/features/auth/components/auth-card";
import {
  DeleteOrganizationForm,
  LeaveOrganizationForm,
  OrganizationSettingsForm,
  TransferOwnershipForm,
} from "@/features/organizations/components/organization-forms";
import { SettingsNav } from "@/features/organizations/components/settings-nav";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { timeZones } from "@/features/organizations/options";
import { listMembers } from "@/server/organizations/members";
import { getMembershipCounts, getOrganizationSettings } from "@/server/organizations/organizations";
import { can } from "@/server/rbac/permissions";
import { roleLabels } from "@/server/rbac/roles";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Settings" };

export default async function OrganizationSettingsPage({
  params,
  searchParams,
}: PageProps<"/[orgSlug]/settings">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const canEdit = can(context.role, "organization:update");
  const isOwner = can(context.role, "organization:transfer_ownership");

  const [query, settings, counts, members] = await Promise.all([
    searchParams,
    getOrganizationSettings(context),
    getMembershipCounts(context),
    // Only an owner needs the member list here, to choose a successor.
    isOwner ? listMembers(context) : Promise.resolve([]),
  ]);
  const notice = organizationNoticeFor(query.notice);
  const successors = members
    .filter((member) => member.status === "ACTIVE" && !member.isSelf)
    .map((member) => ({ id: member.id, name: member.name, role: member.role }));

  return (
    <div className="space-y-10">
      <div>
        <SettingsNav slug={context.organization.slug} canManageMembers={can(context.role, "members:manage")} />
        {notice ? <Notice>{notice}</Notice> : null}
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="mt-1 font-mono text-xs text-muted-foreground">/{settings.slug}</p>
        </header>
      </div>

      <Section title="Organization profile" description="Facts about this organization. The address is permanent.">
        <dl className="grid gap-px overflow-hidden rounded-xl border bg-border text-sm sm:grid-cols-3" data-testid="organization-profile">
          <div className="bg-card p-4">
            <dt className="text-xs text-muted-foreground">Address</dt>
            <dd className="mt-1 font-mono break-all" data-testid="organization-address">
              /{settings.slug}
            </dd>
          </div>
          <div className="bg-card p-4">
            <dt className="text-xs text-muted-foreground">Active members</dt>
            <dd className="mt-1 tabular" data-testid="organization-active-members">
              {counts.active}
            </dd>
          </div>
          <div className="bg-card p-4">
            <dt className="text-xs text-muted-foreground">Your role</dt>
            <dd className="mt-1">{roleLabels[context.role]}</dd>
          </div>
        </dl>
        <p className="mt-2 max-w-xl text-xs text-muted-foreground" data-testid="slug-fixed-note">
          The address was chosen when the organization was created and cannot be changed: every link to it, and every invitation already
          sent, depends on it.
        </p>
      </Section>

      <Section title="General">
        {canEdit ? null : (
          <p
            className="mb-4 flex max-w-md items-start gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
            data-testid="settings-read-only"
          >
            <LockIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>You can view these settings. Only owners and admins can change them.</span>
          </p>
        )}
        <OrganizationSettingsForm
          orgSlug={context.organization.slug}
          canEdit={canEdit}
          timeZones={timeZones()}
          initial={{
            name: settings.name,
            brandColor: settings.brandColor ?? "",
            currency: settings.currency,
            timezone: settings.timezone,
          }}
        />
      </Section>

      <Section
        title="Leave organization"
        description="You will lose access immediately. An owner or admin can add you again later."
      >
        <LeaveOrganizationForm orgSlug={context.organization.slug} />
      </Section>

      {isOwner ? (
        <>
          <Section
            title="Transfer ownership"
            description="The member you choose becomes an owner and you become an admin. This takes effect at once."
          >
            <TransferOwnershipForm orgSlug={context.organization.slug} candidates={successors} />
          </Section>

          <Section
            title="Delete organization"
            description="Everyone loses access immediately and the address cannot be reused. Records are retained, not erased."
            danger
          >
            <DeleteOrganizationForm orgSlug={context.organization.slug} />
          </Section>
        </>
      ) : null}
    </div>
  );
}

function Section({
  title,
  description,
  danger = false,
  children,
}: {
  title: string;
  description?: string;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={danger ? "rounded-xl border border-destructive/30 p-4" : undefined}>
      <h2 className={`text-base font-semibold ${danger ? "text-destructive" : ""}`}>{title}</h2>
      {description ? <p className="mt-1 max-w-xl text-sm text-muted-foreground">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}
