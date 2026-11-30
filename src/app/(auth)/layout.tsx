import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { SignedOutGuard } from "@/components/security/private-content";
import { ThemeToggle } from "@/components/theme/theme-toggle";

/** Shared frame for the signed-out authentication pages. */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex flex-1 flex-col">
      {/* Reloads the document if it still holds a signed-in page. */}
      <SignedOutGuard />
      <header className="flex h-14 items-center justify-between px-4 sm:px-6">
        <Link
          href="/"
          className="rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <Logo />
        </Link>
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pt-8 pb-16 sm:items-center sm:pt-0">
        <div className="w-full max-w-sm">{children}</div>
      </main>
    </div>
  );
}
