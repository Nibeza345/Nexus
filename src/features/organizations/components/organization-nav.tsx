"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

/** Section tabs for an organization. */
export function OrganizationNav({ slug }: { slug: string }) {
  const pathname = usePathname();
  const tabs = [
    { href: `/${slug}`, label: "Overview" },
    { href: `/${slug}/projects`, label: "Projects" },
    { href: `/${slug}/tasks`, label: "My tasks" },
    { href: `/${slug}/employees`, label: "Employees" },
    { href: `/${slug}/departments`, label: "Departments" },
    { href: `/${slug}/finance`, label: "Finance" },
    { href: `/${slug}/analytics`, label: "Analytics" },
    { href: `/${slug}/activity`, label: "Activity" },
    { href: `/${slug}/members`, label: "Members" },
    { href: `/${slug}/settings`, label: "Settings" },
  ];

  return (
    <nav aria-label="Organization" className="border-b print:hidden">
      <ul className="mx-auto flex w-full max-w-5xl gap-1 overflow-x-auto px-2 sm:px-4">
        {tabs.map((tab) => {
          // A section stays highlighted on the pages beneath it.
          const active = pathname === tab.href || (tab.href !== `/${slug}` && pathname.startsWith(`${tab.href}/`));
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative block px-3 py-2.5 text-sm whitespace-nowrap outline-none",
                  "focus-visible:rounded-md focus-visible:ring-3 focus-visible:ring-ring/50",
                  active
                    ? "font-medium text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
