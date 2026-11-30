import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard, FormSkeleton } from "@/features/auth/components/auth-card";
import { SignUpForm } from "@/features/auth/components/auth-forms";
import { redirectIfSignedIn } from "@/server/auth/session";

export const metadata: Metadata = { title: "Create account" };

export default function SignUpPage() {
  return (
    <AuthCard
      title="Create your account"
      description="You will confirm your email address before signing in."
      footer={
        <>
          Already have an account?{" "}
          <Link href="/sign-in" className="font-medium text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <Suspense fallback={<FormSkeleton fields={3} />}>
        <SignUpContent />
      </Suspense>
    </AuthCard>
  );
}

async function SignUpContent() {
  await redirectIfSignedIn();
  return <SignUpForm />;
}
