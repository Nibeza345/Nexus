import { FinanceNav } from "@/features/finance/components/finance-nav";
import { can } from "@/server/rbac/permissions";
import { requireTenant } from "@/server/tenant/require-tenant";

/**
 * Frame for the finance pages: the links between them. The links shown follow
 * the viewer's role; each page and each service checks for itself.
 */
export default async function FinanceLayout({ children, params }: LayoutProps<"/[orgSlug]/finance">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);

  return (
    <>
      <FinanceNav
        slug={context.organization.slug}
        canViewFinance={can(context.role, "finance:view")}
        canManageCategories={can(context.role, "expense_categories:manage")}
      />
      {children}
    </>
  );
}
