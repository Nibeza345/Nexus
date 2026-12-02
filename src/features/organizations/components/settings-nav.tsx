"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

/**
 * One row of links that ties the administration pages together: the
 * organization's settings, its members and invitations, its departments,
 * and the two places where a person's own settings live. Shown at the top of
 * the settings and members pages.
 *
 * It is navigation only. Which pages a role may use, and what it may do
 * there, is decided by each page and each service; the pages a role can only
 * read say so themselves.
 */
export function SettingsNav({ slug, canManageMembers }: { slug: string; canManageMembers: boolean }) {
  const pathname = usePathname();
  const links = [
    { href: `/${slug}/settings`, label: "Organization" },
    { href: `/${slug}/members`, label: canManageMembers ? "Members and invitations" : "Members" },
    { href: `/${slug}/departments`, label: "Departments" },
    { href: `/${slug}/notifications#preferences-heading`, label: "Your notifications" },
    { href: "/account", label: "Your account" },
  ];

  return (
    <nav aria-label="Settings" className="mb-6" data-testid="settings-nav">
      <ul className="flex gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-sm">
        {links.map((link) => {
          const path = link.href.split("#")[0];
          const active = pathname === path;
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
