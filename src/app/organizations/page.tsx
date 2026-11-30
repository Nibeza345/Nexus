import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Building2Icon, PlusIcon } from "lucide-react";

import { AppHeader } from "@/components/layout/app-header";
import { PrivateContentMarker } from "@/components/security/private-content";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/features/auth/components/auth-card";
import { OrganizationAvatar, RoleBadge } from "@/features/organizations/components/badges";
import { organizationNoticeFor } from "@/features/organizations/notices";
import { requireSession } from "@/server/auth/session";
import { listOrganizationsForUser } from "@/server/organizations/organizations";

export const metadata: Metadata = { title: "Your organizations" };

export default function OrganizationsPage({ searchParams }: PageProps<"/organizations">) {
  return (
    // The header needs the user's organizations too, so the whole page
    // streams behind one boundary.
    <Suspense fallback={<OrganizationsSkeleton />}>
      <Organizations searchParams={searchParams} />
    </Suspense>
  );
}

async function Organizations({ searchParams }: Pick<PageProps<"/organizations">, "searchParams">) {
  const session = await requireSession("/organizations");
  const [params, organizations] = await Promise.all([
    searchParams,
    listOrganizationsForUser(session.user.id),
  ]);
  const notice = organizationNoticeFor(params.notice);

  return (
    <>
      <PrivateContentMarker />
      <AppHeader organizations={organizations} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6">
        {notice ? <Notice>{notice}</Notice> : null}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Your organizations</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Signed in as <span className="font-medium text-foreground">{session.user.name}</span>
            </p>
          </div>
          {organizations.length > 0 ? (
            <Link href="/organizations/new" className={buttonVariants()}>
              <PlusIcon data-icon="inline-start" />
              New organization
            </Link>
          ) : null}
        </div>

        {organizations.length === 0 ? (
          <div className="mt-8 flex flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-14 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Building2Icon className="size-5" />
            </span>
            <div>
              <h2 className="text-base font-semibold">You are not in an organization yet</h2>
              <p className="mx-auto mt-1 max-w-sm text-sm text-pretty text-muted-foreground">
                Create one to start working. You will be its owner and can change its settings at
                any time.
              </p>
            </div>
            <Link href="/organizations/new" className={buttonVariants({ size: "lg" })}>
              Create an organization
            </Link>
          </div>
        ) : (
          <ul className="mt-8 divide-y rounded-xl border bg-card" data-testid="organization-list">
            {organizations.map((organization) => (
              <li key={organization.slug}>
                <Link
                  href={`/${organization.slug}`}
                  className="flex items-center gap-3 px-4 py-3 outline-none first:rounded-t-xl last:rounded-b-xl hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <OrganizationAvatar
                    name={organization.name}
                    brandColor={organization.brandColor}
                    className="size-8 text-sm"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{organization.name}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      /{organization.slug}
                    </span>
                  </span>
                  <RoleBadge role={organization.role} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </>
  );
}

function OrganizationsSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="h-14 border-b" />
      <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-10 sm:px-6">
        <div className="space-y-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-40" />
        </div>
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    </div>
  );
}
