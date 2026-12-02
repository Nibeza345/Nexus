import type { Metadata } from "next";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/features/auth/components/auth-card";
import { RoleBadge, StatusBadge } from "@/features/organizations/components/badges";
import { InvitationActions, InviteMemberForm } from "@/features/organizations/components/invitation-forms";
import { MemberActions } from "@/features/organizations/components/member-actions";
import { SettingsNav } from "@/features/organizations/components/settings-nav";
import { isWarningNotice, organizationNoticeFor } from "@/features/organizations/notices";
import { INVITATION_MAX_SENDS } from "@/server/organizations/invitation-token";
import { listInvitations, type InvitationListItem } from "@/server/organizations/invitations";
import { listMembers, type MemberListItem } from "@/server/organizations/members";
import { can } from "@/server/rbac/permissions";
import { assignableRoles, canManageRole, invitableRoles, type Role } from "@/server/rbac/roles";
import { requireTenant } from "@/server/tenant/require-tenant";

export const metadata: Metadata = { title: "Members" };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "?";

export default async function MembersPage({ params, searchParams }: PageProps<"/[orgSlug]/members">) {
  const { orgSlug } = await params;
  const context = await requireTenant(orgSlug);
  const canManage = can(context.role, "members:manage");
  // Shown to owners and admins only. The service refuses everyone else.
  const canInvite = can(context.role, "invitations:manage");
  const [query, members, invitations] = await Promise.all([
    searchParams,
    listMembers(context),
    canInvite ? listInvitations(context) : [],
  ]);
  const notice = organizationNoticeFor(query.notice);

  return (
    <div className="space-y-6">
      <SettingsNav slug={context.organization.slug} canManageMembers={canManage} />
      {notice ? <Notice tone={isWarningNotice(query.notice) ? "warning" : "success"}>{notice}</Notice> : null}
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Members</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {members.filter((member) => member.status === "ACTIVE").length} active{" "}
          {canManage
            ? "· You can manage members whose role is below yours."
            : "· Only owners and admins can manage members."}
        </p>
      </header>

      {/* An organization always has at least its owner, so there is no empty state. */}
      <ul className="divide-y rounded-xl border bg-card" data-testid="member-list">
        {members.map((member) => (
          <MemberRow
            key={member.id}
            member={member}
            orgSlug={context.organization.slug}
            viewerRole={context.role}
            canManage={canManage}
          />
        ))}
      </ul>

      {canInvite ? (
        <>
          <section className="rounded-xl border bg-card p-4 sm:p-5" aria-labelledby="invite-heading">
            <h2 id="invite-heading" className="text-base font-semibold">
              Invite someone
            </h2>
            <p className="mt-1 mb-4 text-sm text-muted-foreground">
              They receive an email with a link that is valid for 7 days and must accept it signed in with
              that address.
            </p>
            <InviteMemberForm orgSlug={context.organization.slug} roles={[...invitableRoles(context.role)]} />
          </section>

          <section aria-labelledby="pending-heading" className="space-y-3">
            <h2 id="pending-heading" className="text-base font-semibold">
              Pending invitations
            </h2>
            {invitations.length === 0 ? (
              <p
                className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground"
                data-testid="no-invitations"
              >
                No invitations are waiting for an answer.
              </p>
            ) : (
              <ul className="divide-y rounded-xl border bg-card" data-testid="invitation-list">
                {invitations.map((invitation) => (
                  <InvitationRow key={invitation.id} invitation={invitation} orgSlug={context.organization.slug} />
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

function InvitationRow({ invitation, orgSlug }: { invitation: InvitationListItem; orgSlug: string }) {
  const expired = invitation.status === "EXPIRED";

  return (
    <li
      className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3"
      data-testid="invitation-row"
      data-invitation-email={invitation.email}
    >
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="truncate">{invitation.email}</span>
          <RoleBadge role={invitation.role} />
          {expired ? (
            <Badge variant="outline" className="border-warning/30 bg-warning/10 text-warning">
              Expired
            </Badge>
          ) : null}
        </p>
        <p className="text-xs text-muted-foreground">
          Invited by {invitation.invitedByName} · {expired ? "Expired" : "Expires"}{" "}
          {dateFormat.format(invitation.expiresAt)} · Sent {invitation.sendCount} of {INVITATION_MAX_SENDS} times
        </p>
      </div>
      {/* An admin sees, but cannot act on, an invitation to become an admin. */}
      {invitation.manageable ? (
        <InvitationActions
          orgSlug={orgSlug}
          invitationId={invitation.id}
          email={invitation.email}
          canResend={!expired && invitation.sendCount < INVITATION_MAX_SENDS}
        />
      ) : null}
    </li>
  );
}

function MemberRow({
  member,
  orgSlug,
  viewerRole,
  canManage,
}: {
  member: MemberListItem;
  orgSlug: string;
  viewerRole: Role;
  canManage: boolean;
}) {
  // Which controls to show. The same rules decide again on the server when
  // an action is submitted, against the roles in the database at that time.
  const manageable =
    canManage && !member.isSelf && member.status !== "REMOVED" && canManageRole(viewerRole, member.role);

  return (
    <li
      className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3"
      data-testid="member-row"
      data-member-email={member.email}
    >
      <Avatar>
        <AvatarFallback>{initials(member.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="truncate">{member.name}</span>
          {member.isSelf ? <Badge variant="secondary">You</Badge> : null}
          <RoleBadge role={member.role} />
          <StatusBadge status={member.status} />
        </p>
        <p className="truncate text-xs text-muted-foreground">{member.email}</p>
      </div>
      {manageable ? (
        <MemberActions
          orgSlug={orgSlug}
          memberId={member.id}
          memberName={member.name}
          role={member.role}
          status={member.status}
          assignableRoles={[...assignableRoles(viewerRole)]}
        />
      ) : null}
    </li>
  );
}
