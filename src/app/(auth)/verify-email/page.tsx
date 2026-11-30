import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard, FormSkeleton, Notice } from "@/features/auth/components/auth-card";
import {
  ConfirmEmailForm,
  ResendVerificationForm,
} from "@/features/auth/components/auth-forms";

export const metadata: Metadata = {
  title: "Confirm your email",
  // The URL can carry a single-use token: keep it out of search indexes.
  robots: { index: false, follow: false },
};

const signInLink = (
  <>
    Already confirmed?{" "}
    <Link href="/sign-in" className="font-medium text-primary underline-offset-4 hover:underline">
      Sign in
    </Link>
  </>
);

export default function VerifyEmailPage({ searchParams }: PageProps<"/verify-email">) {
  return (
    <Suspense
      fallback={
        <AuthCard title="Confirm your email">
          <FormSkeleton fields={1} />
        </AuthCard>
      }
    >
      <VerifyEmailContent searchParams={searchParams} />
    </Suspense>
  );
}

async function VerifyEmailContent({ searchParams }: Pick<PageProps<"/verify-email">, "searchParams">) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : undefined;

  // Arrived from the emailed link. Opening the page changes nothing: the
  // address is confirmed only when the button is pressed.
  if (token) {
    return (
      <AuthCard
        title="Confirm your email"
        description="Press the button to confirm this email address and finish setting up your account."
        footer={signInLink}
      >
        <ConfirmEmailForm token={token} />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Check your email"
      description="We sent a confirmation link to the address you gave us. It expires in 1 hour. Open it on this device to finish signing up."
      footer={signInLink}
    >
      {params.sent === "1" ? (
        <Notice>Account details received. Look for an email from NEXUS.</Notice>
      ) : null}
      <div className="space-y-3">
        <p className="text-sm font-medium">Nothing arrived?</p>
        <ResendVerificationForm />
      </div>
    </AuthCard>
  );
}
