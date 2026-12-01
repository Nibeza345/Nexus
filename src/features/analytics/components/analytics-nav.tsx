"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { cn } from "@/lib/utils";

/**
 * Links between the analytics sections. The selected period travels with
 * them, so moving between sections does not reset it. Which sections are
 * listed follows the viewer's role, as a convenience: every page and every
 * query behind them checks for itself.
 */
export function AnalyticsNav({ slug, showWorkforce, financeLabel }: { slug: string; showWorkforce: boolean; financeLabel: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const base = `/${slug}/analytics`;

  // Only the period is carried over; a filter of one section means nothing in another.
  const period = new URLSearchParams();
  for (const name of ["range", "from", "to"]) {
    const value = params.get(name);
    if (value) period.set(name, value);
  }
  const query = period.toString();
  const withPeriod = (href: string) => (query ? `${href}?${query}` : href);

  const links = [
    { href: base, label: "Overview", exact: true },
    { href: `${base}/projects`, label: "Projects" },
    { href: `${base}/tasks`, label: "Tasks" },
    ...(showWorkforce ? [{ href: `${base}/workforce`, label: "Workforce" }] : []),
    { href: `${base}/finance`, label: financeLabel },
  ] as { href: string; label: string; exact?: boolean }[];

  return (
    <nav aria-label="Analytics" className="mb-6" data-testid="analytics-nav">
      <ul className="flex gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-sm">
        {links.map((link) => {
          const active = link.exact ? pathname === link.href : pathname === link.href || pathname.startsWith(`${link.href}/`);
          return (
            <li key={link.href}>
              <Link
                href={withPeriod(link.href)}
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
