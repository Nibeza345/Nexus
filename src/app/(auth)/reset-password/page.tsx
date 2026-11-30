import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { AuthCard, FormSkeleton } from "@/features/auth/components/auth-card";
import { ResetPasswordForm } from "@/features/auth/components/auth-forms";

export const metadata: Metadata = {
  title: "Choose a new password",
  // The URL carries a single-use token: keep it out of search indexes.
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  return (
    <Suspense
      fallback={
        <AuthCard title="Choose a new password">
          <FormSkeleton />
        </AuthCard>
      }
    >
      <ResetPasswordContent searchParams={searchParams} />
    </Suspense>
  );
}

async function ResetPasswordContent({ searchParams }: Pick<PageProps<"/reset-password">, "searchParams">) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : undefined;

  if (!token) {
    return (
      <AuthCard
        title="This link is not valid"
        description="Password reset links work once and expire after 1 hour. Request a new one to continue."
      >
        <Link href="/forgot-password" className={buttonVariants({ size: "lg", className: "w-full" })}>
          Request a new link
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Choose a new password"
      description="Setting a new password signs you out on every device."
    >
      <ResetPasswordForm token={token} />
    </AuthCard>
  );
}
