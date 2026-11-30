import type { Metadata } from "next";
import Link from "next/link";

import { Notice } from "@/features/auth/components/auth-card";
import { OrganizationAvatar, RoleBadge } from "@/features/organizations/components/badges";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { getMembershipCounts } from "@/server/organizations/organizations";
import { ROLES, roleLabels } from "@/server/rbac/roles";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Overview" };

export default async function OrganizationOverviewPage({
  params,
  searchParams,
}: PageProps<"/[orgSlug]">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const [query, counts] = await Promise.all([searchParams, getMembershipCounts(context)]);
  const notice = organizationNoticeFor(query.notice);
  const { organization } = context;

  return (
    <div className="space-y-8">
      {notice ? <Notice>{notice}</Notice> : null}
      <header className="flex flex-wrap items-center gap-3">
        <OrganizationAvatar name={organization.name} brandColor={organization.brandColor} className="size-10 text-base" />
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{organization.name}</h1>
          <p className="font-mono text-xs text-muted-foreground">/{organization.slug}</p>
        </div>
        <div className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
          Your role <RoleBadge role={context.role} />
        </div>
      </header>

      <section aria-labelledby="people-heading">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="people-heading" className="text-base font-semibold">
            People
          </h2>
          <Link href={`/${organization.slug}/members`} className="text-sm text-primary underline-offset-4 hover:underline">
            View members
          </Link>
        </div>
        {/* Counted from the membership table on each request. */}
        <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-5">
          <Stat label="Active members" value={counts.active} testId="count-active" emphasised />
          {ROLES.map((role) => (
            <Stat key={role} label={`${roleLabels[role]}s`} value={counts.byRole[role]} testId={`count-${role}`} />
          ))}
        </dl>
        {counts.byStatus ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {counts.byStatus.SUSPENDED} suspended · {counts.byStatus.REMOVED} removed
          </p>
        ) : null}
      </section>

      <section aria-labelledby="details-heading">
        <h2 id="details-heading" className="text-base font-semibold">
          Details
        </h2>
        <dl className="mt-3 divide-y rounded-xl border bg-card text-sm">
          <Row label="Currency">{organization.currency}</Row>
          <Row label="Time zone">{organization.timezone.replaceAll("_", " ")}</Row>
        </dl>
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  testId,
  emphasised = false,
}: {
  label: string;
  value: number;
  testId: string;
  emphasised?: boolean;
}) {
  return (
    <div className={`bg-card p-4 ${emphasised ? "col-span-2 sm:col-span-1" : ""}`}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular mt-1 text-2xl font-semibold" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
