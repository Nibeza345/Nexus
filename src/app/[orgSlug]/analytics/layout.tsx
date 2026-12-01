import { Suspense } from "react";

import { AnalyticsNav } from "@/features/analytics/components/analytics-nav";
import { analyticsAccess } from "@/server/analytics/access";
import { requireTenant } from "@/server/tenant/require-tenant";

/**
 * Frame for the analytics pages: the links between sections. Which are shown
 * follows the viewer's role; each page and each query checks for itself.
 */
export default async function AnalyticsLayout({ children, params }: LayoutProps<"/[orgSlug]/analytics">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const access = analyticsAccess(context.role);

  return (
    <>
      {/* The navigation reads the period from the address, which only exists at request time. */}
      <Suspense fallback={<div className="mb-6 h-10 rounded-lg bg-muted" aria-hidden="true" />}>
        <AnalyticsNav slug={context.organization.slug} showWorkforce={access.workforce} financeLabel={access.invoices ? "Finance" : "My expenses"} />
      </Suspense>
      {children}
    </>
  );
}
