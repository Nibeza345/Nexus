import { Suspense } from "react";
import type { Metadata } from "next";

import { SiteHeader } from "@/components/layout/site-header";
import { PrivateContentMarker } from "@/components/security/private-content";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ChangePasswordForm,
  RevokeOtherSessionsForm,
  RevokeSessionButton,
  SignOutButton,
} from "@/features/auth/components/account-forms";
import { Notice } from "@/features/auth/components/auth-card";
import { accountNoticeFor } from "@/features/auth/notices";
import { describeUserAgent } from "@/features/auth/user-agent";
import { listDeviceSessions, requireSession } from "@/server/auth/session";

export const metadata: Metadata = { title: "Account" };

// Fixed locale and zone: the server cannot know the viewer's, and a value
// that differs between server and browser would cause a hydration mismatch.
const dateTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export default function AccountPage({ searchParams }: PageProps<"/account">) {
  return (
    <>
      <SiteHeader actions={<SignOutButton />} />
      <main className="mx-auto w-full max-w-3xl flex-1 space-y-10 px-4 py-10 sm:px-6">
        {/* Everything below depends on the session, so it streams per request. */}
        <Suspense fallback={<AccountSkeleton />}>
          <AccountContent searchParams={searchParams} />
        </Suspense>
      </main>
    </>
  );
}

async function AccountContent({ searchParams }: Pick<PageProps<"/account">, "searchParams">) {
  // Authoritative check. The proxy only short-circuits obvious cases.
  const session = await requireSession("/account");
  const [params, sessions] = await Promise.all([searchParams, listDeviceSessions()]);
  const others = sessions.filter((device) => !device.current);
  const notice = accountNoticeFor(params.notice);

  return (
    <>
      {/* This document now holds a user's data: see SignedOutGuard. */}
      <PrivateContentMarker />
      <header>
        {notice ? <Notice>{notice}</Notice> : null}
        <h1 className="text-2xl font-semibold tracking-tight">Account</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{session.user.name}</span>
        </p>
      </header>

      <Section title="Profile">
        <dl className="divide-y rounded-xl border bg-card text-sm">
          <Row label="Name">{session.user.name}</Row>
          <Row label="Email">
            <span className="flex flex-wrap items-center gap-2">
              <span data-testid="account-email">{session.user.email}</span>
              {session.user.emailVerified ? (
                <Badge variant="outline" className="border-success/25 bg-success/10 text-success">
                  Verified
                </Badge>
              ) : null}
            </span>
          </Row>
        </dl>
      </Section>

      <Section
        title="Password"
        description="Changing your password signs you out on all other devices."
      >
        <ChangePasswordForm />
      </Section>

      <Section
        title="Devices"
        description="Where your account is signed in. Times are in UTC."
      >
        <ul className="divide-y rounded-xl border bg-card text-sm" data-testid="device-list">
          {sessions.map((device) => {
            const label = describeUserAgent(device.userAgent);
            return (
              <li key={device.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {label}
                    {device.current ? <Badge variant="secondary">This device</Badge> : null}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {device.ipAddress ?? "Unknown address"} · Signed in{" "}
                    {dateTime.format(device.createdAt)}
                  </p>
                </div>
                {device.current ? null : <RevokeSessionButton sessionId={device.id} label={label} />}
              </li>
            );
          })}
        </ul>
        {others.length > 0 ? (
          <div className="mt-4">
            <RevokeOtherSessionsForm />
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            You are not signed in anywhere else.
          </p>
        )}
      </Section>
    </>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h2 className="text-base font-semibold">{title}</h2>
      {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

function AccountSkeleton() {
  return (
    <div className="space-y-10" aria-hidden="true">
      <div className="space-y-2">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-4 w-48" />
      </div>
      {[0, 1, 2].map((index) => (
        <div key={index} className="space-y-4">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      ))}
    </div>
  );
}
