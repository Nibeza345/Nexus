import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { CircleCheckIcon, CircleMinusIcon, type LucideIcon } from "lucide-react";

import { SiteHeader } from "@/components/layout/site-header";
import { PrivateContentMarker } from "@/components/security/private-content";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ChangePasswordForm,
  ProfileForm,
  RevokeOtherSessionsForm,
  RevokeSessionButton,
  SignOutButton,
} from "@/features/auth/components/account-forms";
import { Notice } from "@/features/auth/components/auth-card";
import { accountNoticeFor } from "@/features/auth/notices";
import { describeUserAgent } from "@/features/auth/user-agent";
import { OrganizationAvatar, RoleBadge } from "@/features/organizations/components/badges";
import { listDeviceSessions, requireSession } from "@/server/auth/session";
import { listOrganizationsForUser } from "@/server/organizations/organizations";

export const metadata: Metadata = { title: "Account" };

// Fixed locale and zone: the server cannot know the viewer's, and a value
// that differs between server and browser would cause a hydration mismatch.
const dateTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const sections = [
  { id: "profile", label: "Profile" },
  { id: "security", label: "Security" },
  { id: "devices", label: "Devices" },
  { id: "organizations", label: "Organizations" },
  { id: "preferences", label: "Preferences" },
] as const;

export default function AccountPage({ searchParams }: PageProps<"/account">) {
  return (
    <>
      <SiteHeader
        actions={
          <>
            <Link href="/organizations" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Organizations
            </Link>
            <SignOutButton />
          </>
        }
      />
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
  const [params, sessions, organizations] = await Promise.all([
    searchParams,
    listDeviceSessions(),
    // The person's own memberships, by the session's user id. Nothing here is taken from the request.
    listOrganizationsForUser(session.user.id),
  ]);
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
          Signed in as{" "}
          <span className="font-medium text-foreground" data-testid="account-name">
            {session.user.name}
          </span>
          . These settings are yours and follow you into every organization.
        </p>
      </header>

      <nav aria-label="Account sections" data-testid="account-sections">
        <ul className="flex gap-1 overflow-x-auto rounded-lg bg-muted p-1 text-sm">
          {sections.map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                className="block rounded-md px-3 py-1.5 whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {section.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <Section id="profile" title="Profile" description="How you appear to the people you work with.">
        <ProfileForm name={session.user.name} />
        <dl className="mt-6 divide-y rounded-xl border bg-card text-sm">
          <Row label="Email">
            <span className="flex flex-wrap items-center justify-end gap-2">
              <span data-testid="account-email">{session.user.email}</span>
              {session.user.emailVerified ? (
                <Badge variant="outline" className="border-success/25 bg-success/10 text-success">
                  Verified
                </Badge>
              ) : null}
            </span>
          </Row>
        </dl>
        <p className="mt-2 text-xs text-muted-foreground" data-testid="email-fixed-note">
          Your email address is how you sign in and cannot be changed here. Profile pictures are not supported.
        </p>
      </Section>

      <Section id="security" title="Security" description="What protects this account, as it is now.">
        <ul className="divide-y rounded-xl border bg-card text-sm" data-testid="security-status">
          <Status ok={session.user.emailVerified} label="Email address" detail={session.user.emailVerified ? "Confirmed." : "Not confirmed yet."} />
          <Status ok label="Sign-in method" detail="Email and password." />
          <Status
            ok
            label="Signed-in devices"
            detail={others.length === 0 ? "Only this one." : `This one and ${others.length} other${others.length === 1 ? "" : "s"}. Review them under Devices.`}
          />
          <Status ok={false} label="Two-step verification" detail="Not available in NEXUS. Use a long password that you do not use anywhere else." />
        </ul>
        <h3 className="mt-6 text-sm font-semibold">Change password</h3>
        <p className="mt-1 mb-4 text-sm text-muted-foreground">You need your current password. Changing it signs you out on all other devices.</p>
        <ChangePasswordForm />
      </Section>

      <Section id="devices" title="Devices" description="Where your account is signed in. Times are in UTC.">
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

      <Section id="organizations" title="Organizations" description="The organizations you belong to, and your role in each. Leaving one is done from its settings.">
        {organizations.length === 0 ? (
          <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground" data-testid="account-no-organizations">
            You do not belong to an organization yet.{" "}
            <Link href="/organizations/new" className="text-primary underline-offset-4 hover:underline">
              Create one
            </Link>
            , or ask to be invited to one.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card text-sm" data-testid="account-organizations">
            {organizations.map((organization) => (
              <li key={organization.slug} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3" data-testid="account-organization">
                <span className="flex min-w-0 items-center gap-2">
                  <OrganizationAvatar name={organization.name} brandColor={organization.brandColor} />
                  <Link href={`/${organization.slug}`} className="truncate font-medium underline-offset-4 hover:underline">
                    {organization.name}
                  </Link>
                  <RoleBadge role={organization.role} />
                </span>
                <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <Link href={`/${organization.slug}/notifications#preferences-heading`} className="text-primary underline-offset-4 hover:underline">
                    Notification preferences
                  </Link>
                  <Link href={`/${organization.slug}/settings`} className="text-primary underline-offset-4 hover:underline">
                    Organization settings
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="preferences" title="Preferences">
        <dl className="divide-y rounded-xl border bg-card text-sm">
          <Row label="Theme">
            <span className="text-muted-foreground">Light, dark, or follow this device: use the theme button at the top of any page. Kept in this browser.</span>
          </Row>
          <Row label="Notifications">
            <span className="text-muted-foreground">Chosen separately for each organization, from the list above.</span>
          </Row>
        </dl>
      </Section>
    </>
  );
}

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    // The offset keeps a heading reached through the section links clear of the top edge.
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-6">
      <h2 id={`${id}-heading`} className="text-base font-semibold">
        {title}
      </h2>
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

/** One line of the security summary. The state is given by an icon and by the words, not by colour. */
function Status({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  const Icon: LucideIcon = ok ? CircleCheckIcon : CircleMinusIcon;
  return (
    <li className="flex items-start gap-3 px-4 py-3" data-ok={ok}>
      <Icon className={ok ? "mt-0.5 size-4 shrink-0 text-success" : "mt-0.5 size-4 shrink-0 text-muted-foreground"} aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-medium">{label}</p>
        <p className="text-muted-foreground">{detail}</p>
      </div>
    </li>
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
