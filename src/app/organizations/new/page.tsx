import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";

import { AppHeader } from "@/components/layout/app-header";
import { PrivateContentMarker } from "@/components/security/private-content";
import { Skeleton } from "@/components/ui/skeleton";
import { FormSkeleton } from "@/features/auth/components/auth-card";
import { CreateOrganizationForm } from "@/features/organizations/components/organization-forms";
import { requireSession } from "@/server/auth/session";
import { listOrganizationsForUser } from "@/server/organizations/organizations";

export const metadata: Metadata = { title: "New organization" };

export default function NewOrganizationPage() {
  return (
    <Suspense
      fallback={
        <div aria-hidden="true">
          <div className="h-14 border-b" />
          <div className="mx-auto w-full max-w-sm space-y-6 px-4 py-12">
            <Skeleton className="h-7 w-48" />
            <FormSkeleton />
          </div>
        </div>
      }
    >
      <NewOrganization />
    </Suspense>
  );
}

async function NewOrganization() {
  const session = await requireSession("/organizations/new");
  const organizations = await listOrganizationsForUser(session.user.id);

  return (
    <>
      <PrivateContentMarker />
      <AppHeader organizations={organizations} />
      <main className="mx-auto w-full max-w-sm flex-1 px-4 py-12">
        <h1 className="text-2xl font-semibold tracking-tight">Create an organization</h1>
        <p className="mt-2 text-sm text-pretty text-muted-foreground">
          An organization holds your team and its work. You will be its owner.
        </p>
        <div className="mt-6">
          <CreateOrganizationForm />
        </div>
        <p className="mt-6 text-sm text-muted-foreground">
          <Link href="/organizations" className="underline-offset-4 hover:text-foreground hover:underline">
            Back to your organizations
          </Link>
        </p>
      </main>
    </>
  );
}
