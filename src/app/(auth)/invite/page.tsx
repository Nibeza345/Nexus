import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { AuthCard, FormSkeleton, Notice } from "@/features/auth/components/auth-card";
import { RespondToInvitation } from "@/features/organizations/components/invitation-forms";
import { getSession, signInPath } from "@/server/auth/session";
import { INVITATION_PATH } from "@/server/organizations/invitation-email";
import { normalizeEmail } from "@/server/organizations/invitation-token";
import { invitedEmailFor, previewInvitation } from "@/server/organizations/invitations";
import { roleLabels } from "@/server/rbac/roles";

export const metadata: Metadata = {
  title: "Invitation",
  // The URL carries a single-use token: keep it out of search indexes.
  robots: { index: false, follow: false },
};

const linkClass = "font-medium text-primary underline-offset-4 hover:underline";
const expiryFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

export default function InvitePage({ searchParams }: PageProps<"/invite">) {
  return (
    <Suspense
      fallback={
        <AuthCard title="Invitation">
          <FormSkeleton fields={1} />
        </AuthCard>
      }
    >
      <InviteContent searchParams={searchParams} />
    </Suspense>
  );
}

/**
 * Rendering this page only reads. Whatever fetches the link (a browser, a
 * mail scanner, a link preview) changes nothing: joining happens when the
 * Accept form is submitted by a signed-in user, and only then.
 */
async function InviteContent({ searchParams }: Pick<PageProps<"/invite">, "searchParams">) {
  // An invitation is live or not as of this request: never prerendered.
  await connection();
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : undefined;

  if (params.declined === "1" && !token) {
    return (
      <AuthCard title="Invitation declined" description="You have declined the invitation. Nothing else is needed.">
        <Link href="/" className={linkClass}>
          Go to the home page
        </Link>
      </AuthCard>
    );
  }

  const preview = token ? await previewInvitation(token) : null;
  // One page for every invitation that cannot be used: unknown, expired,
  // revoked, declined, already accepted. Which of these it was is not said.
  if (!token || !preview) {
    return (
      <AuthCard
        title="This invitation is not valid"
        description="It may have expired, been withdrawn, or already been used. Ask the person who invited you to send a new one."
      >
        <div data-testid="invitation-invalid">
          <Link href="/sign-in" className={linkClass}>
            Go to sign in
          </Link>
        </div>
      </AuthCard>
    );
  }

  const [session, invitedEmail] = await Promise.all([getSession(), invitedEmailFor(token)]);
  const returnPath = `${INVITATION_PATH}?token=${encodeURIComponent(token)}`;
  const matches = session !== null && invitedEmail !== null && normalizeEmail(session.user.email) === invitedEmail;
  const canAccept = matches && session.user.emailVerified;

  return (
    <AuthCard
      title={`Join ${preview.organizationName}`}
      description={
        <>
          {preview.inviterName} has invited <span className="font-medium text-foreground">{preview.emailHint}</span>{" "}
          to join <span className="font-medium text-foreground">{preview.organizationName}</span> as{" "}
          <span className="font-medium text-foreground" data-testid="invitation-role">
            {roleLabels[preview.role]}
          </span>
          . The invitation expires on {expiryFormat.format(preview.expiresAt)}.
        </>
      }
    >
      <div className="space-y-4" data-testid="invitation-pending">
        {session === null ? (
          <div className="space-y-3" data-testid="invitation-signed-out">
            <p className="text-sm text-muted-foreground">
              To accept, sign in with the invited email address. If you do not have an account yet, create one
              with that address, confirm it, then open this link again.
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
              <Link href={signInPath(returnPath)} className={linkClass}>
                Sign in to accept
              </Link>
              <Link href="/sign-up" className={linkClass}>
                Create an account
              </Link>
            </div>
          </div>
        ) : !matches ? (
          <Notice tone="warning">
            <span data-testid="invitation-mismatch">
              You are signed in as {session.user.email}, but this invitation was sent to a different address. Sign
              out and sign in with the invited address to accept it.
            </span>
          </Notice>
        ) : !session.user.emailVerified ? (
          <Notice tone="warning">Confirm your email address before accepting this invitation.</Notice>
        ) : (
          <p className="text-sm text-muted-foreground">
            You are signed in as {session.user.email}. Nothing happens until you choose.
          </p>
        )}
        <RespondToInvitation token={token} canAccept={canAccept} />
      </div>
    </AuthCard>
  );
}
