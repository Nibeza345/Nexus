import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard, FormSkeleton, Notice } from "@/features/auth/components/auth-card";
import { SignInForm } from "@/features/auth/components/auth-forms";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { redirectIfSignedIn, SIGNED_IN_HOME } from "@/server/auth/session";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <AuthCard
      title="Sign in"
      description="Welcome back. Enter your details to continue."
      footer={
        <>
          New to NEXUS?{" "}
          <Link href="/sign-up" className="font-medium text-primary underline-offset-4 hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      {/* The session and the query string are request data, so this part streams. */}
      <Suspense fallback={<FormSkeleton />}>
        <SignInContent searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}

async function SignInContent({ searchParams }: Pick<PageProps<"/sign-in">, "searchParams">) {
  await redirectIfSignedIn();
  const params = await searchParams;
  const next = safeRedirectPath(params.next, SIGNED_IN_HOME);

  return (
    <>
      {params.reset === "1" ? (
        <Notice>Your password has been changed. Sign in with the new one.</Notice>
      ) : null}
      {params.verified === "1" ? (
        <Notice>Your email is confirmed. Sign in to continue.</Notice>
      ) : null}
      <SignInForm next={next === SIGNED_IN_HOME ? undefined : next} />
    </>
  );
}
