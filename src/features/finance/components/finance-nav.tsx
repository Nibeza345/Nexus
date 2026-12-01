"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

/**
 * Links between the finance pages. Which ones are shown follows the viewer's
 * role, as a convenience: every page behind them checks for itself.
 */
export function FinanceNav({ slug, canViewFinance, canManageCategories }: { slug: string; canViewFinance: boolean; canManageCategories: boolean }) {
  const pathname = usePathname();
  const base = `/${slug}/finance`;
  const links = [
    ...(canViewFinance
      ? [
          { href: base, label: "Overview", exact: true },
          { href: `${base}/invoices`, label: "Invoices" },
          { href: `${base}/clients`, label: "Clients" },
        ]
      : []),
    { href: `${base}/expenses`, label: "Expenses", except: `${base}/expenses/categories` },
    ...(canManageCategories ? [{ href: `${base}/expenses/categories`, label: "Expense categories" }] : []),
  ] as { href: string; label: string; exact?: boolean; except?: string }[];

  return (
    <nav aria-label="Finance" className="mb-6 print:hidden" data-testid="finance-nav">
      <ul className="flex gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-sm">
        {links.map((link) => {
          const under = pathname === link.href || pathname.startsWith(`${link.href}/`);
          const active = link.exact ? pathname === link.href : under && !(link.except && pathname.startsWith(link.except));
          return (
            <li key={link.href}>
              <Link
                href={link.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "block rounded-md px-3 py-1.5 whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  active ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {link.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
