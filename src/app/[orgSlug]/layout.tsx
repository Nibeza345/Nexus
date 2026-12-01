import { Suspense } from "react";

import { AppHeader } from "@/components/layout/app-header";
import { PrivateContentMarker } from "@/components/security/private-content";
import { Skeleton } from "@/components/ui/skeleton";
import { OrganizationNav } from "@/features/organizations/components/organization-nav";
import { countUnread } from "@/server/notifications/notifications";
import { listOrganizationsForUser } from "@/server/organizations/organizations";
import { requireTenant } from "@/server/tenant/require-tenant";

/**
 * Frame for every page of an organization.
 *
 * The slug in the URL is checked on every request: the user must be signed
 * in and an active member. That check happens twice, on purpose:
 *
 * - in the proxy, before rendering, which is what gives a non-member a real
 *   HTTP 404 (once this layout runs the response has already started with
 *   status 200, so `notFound()` here could only change what is shown);
 * - here and in each page, through `requireTenant`, which is the check the
 *   data access actually depends on. It does not rely on the proxy having
 *   run. Within one request it is resolved once.
 */
export default function OrganizationLayout({ children, params }: LayoutProps<"/[orgSlug]">) {
  return (
    <Suspense fallback={<FrameSkeleton />}>
      <OrganizationFrame params={params}>{children}</OrganizationFrame>
    </Suspense>
  );
}

async function OrganizationFrame({ children, params }: LayoutProps<"/[orgSlug]">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  // The unread count is the viewer's own, in this organization, counted on each request.
  const [organizations, unread] = await Promise.all([listOrganizationsForUser(context.user.id), countUnread(context)]);

  return (
    <>
      <PrivateContentMarker />
      <AppHeader organizations={organizations} currentSlug={context.organization.slug} unreadNotifications={unread} />
      <OrganizationNav slug={context.organization.slug} />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
        <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
      </main>
    </>
  );
}

function PageSkeleton() {
  return (
    <div className="space-y-6" aria-hidden="true">
      <Skeleton className="h-7 w-64" />
      <Skeleton className="h-32 w-full rounded-xl" />
      <Skeleton className="h-48 w-full rounded-xl" />
    </div>
  );
}

function FrameSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="h-14 border-b" />
      <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
        <PageSkeleton />
      </div>
    </div>
  );
}
