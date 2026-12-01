import Link from "next/link";
import { BellIcon } from "lucide-react";

import { LogoMark } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { buttonVariants } from "@/components/ui/button";
import {
  OrganizationSwitcher,
  type SwitcherOrganization,
} from "@/features/organizations/components/organization-switcher";

/** Top bar for signed-in pages: organization switcher on the left, account on the right. */
export function AppHeader({
  organizations,
  currentSlug,
  unreadNotifications,
}: {
  organizations: SwitcherOrganization[];
  currentSlug?: string;
  /** The signed-in member's unread notifications in the current organization. Omitted outside an organization. */
  unreadNotifications?: number;
}) {
  return (
    <header className="border-b print:hidden">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between gap-2 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-1">
          <Link
            href="/organizations"
            aria-label="NEXUS: your organizations"
            className="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <LogoMark />
          </Link>
          <span aria-hidden="true" className="px-1 text-muted-foreground/50">
            /
          </span>
          <OrganizationSwitcher organizations={organizations} currentSlug={currentSlug} />
        </div>
        <nav className="flex items-center gap-1" aria-label="Account">
          {currentSlug !== undefined && unreadNotifications !== undefined ? (
            // A link, not a live widget: the number is counted when the page is rendered, and again on every
            // navigation and after every action. Nothing polls, and nothing pretends to be real time.
            <Link
              href={`/${currentSlug}/notifications`}
              aria-label={unreadNotifications === 0 ? "Notifications: none unread" : `Notifications: ${unreadNotifications} unread`}
              className={buttonVariants({ variant: "ghost", size: "sm", className: "relative" })}
              data-testid="notification-bell"
            >
              <BellIcon aria-hidden="true" />
              {unreadNotifications > 0 ? (
                <span
                  aria-hidden="true"
                  data-testid="notification-badge"
                  className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.625rem] leading-none font-semibold text-primary-foreground tabular"
                >
                  {unreadNotifications > 99 ? "99+" : unreadNotifications}
                </span>
              ) : null}
            </Link>
          ) : null}
          <Link href="/account" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Account
          </Link>
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}
