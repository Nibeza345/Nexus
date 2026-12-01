import Link from "next/link";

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
}: {
  organizations: SwitcherOrganization[];
  currentSlug?: string;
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
          <Link href="/account" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Account
          </Link>
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}
