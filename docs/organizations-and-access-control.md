# Organizations and access control

Every organization lives at `/<slug>`. A user can belong to several, with a
different role in each.

## Tenant context

A `TenantContext` is proof that a specific user is, right now, an active
member of a specific organization, with their current role. Every
tenant-scoped operation takes one as its first argument.

- **One way to get it.** `requireTenant(slug)` in pages and actions, which
  takes the user from the session and the membership from PostgreSQL on every
  request ([`src/server/tenant/`](../src/server/tenant/)). Nothing from the
  client is trusted: the slug is only a lookup key.
- **It cannot be forged.** Genuine contexts are frozen and recorded in a
  private registry. A hand-built object, or a copy with one field changed, is
  rejected at runtime by `assertTenantContext`, which every service calls.
- **One answer for every refusal.** An organization that does not exist, was
  deleted, or that the user is not an active member of (never joined,
  suspended, removed) all produce the same not-found page with a real
  **HTTP 404**. Signed-out visitors are sent to sign-in for any address,
  existing or not.
- **The status code is decided before rendering.** With Cache Components a
  response starts (status 200) before a page's own checks run, so
  `notFound()` inside a page can change what is shown but not the status.
  [`src/proxy.ts`](../src/proxy.ts) therefore verifies the session and the
  membership against the database
  ([`tenantGate`](../src/server/tenant/gate.ts)) and answers 404 itself. This is
  in addition to `requireTenant`, not instead of it: pages and actions still
  check for themselves and do not depend on the proxy having run. The cost is
  one extra session and membership lookup per organization page request, plus
  one project lookup (and one task lookup) when the path names a project (or
  a task). If the gate were removed nothing would become readable: those
  pages would show the not-found screen with status 200 instead of 404.
- **No organization id ever comes from a request.** Services take the
  organization from the context. Member ids from forms are looked up as
  `(organizationId from context, memberId)`, so an id from another
  organization simply does not match.

## Roles

`OWNER > ADMIN > MANAGER > EMPLOYEE`. All rules live in two pure modules,
[`src/server/rbac/roles.ts`](../src/server/rbac/roles.ts) and
[`permissions.ts`](../src/server/rbac/permissions.ts); application code never
compares roles itself.

| Capability | Owner | Admin | Manager | Employee |
| ---------- | :---: | :---: | :-----: | :------: |
| View the organization and its active members | ✓ | ✓ | ✓ | ✓ |
| See suspended and removed members | ✓ | ✓ | | |
| Change organization settings | ✓ | ✓ | | |
| Manage members (change role, suspend, reactivate, remove) | any other member | managers and employees | | |
| Roles they may assign | any, including owner | manager, employee | | |
| Invite people, as | admin, manager, employee | manager, employee | | |
| See, resend and revoke pending invitations | ✓ | those for manager or employee | | |
| Transfer ownership | ✓ | | | |
| Delete the organization | ✓ | | | |
| Leave the organization | ✓ unless last owner | ✓ | ✓ | ✓ |

Rules on top of the table:

- Nobody changes their own role, suspends themselves or removes themselves
  through member management. Leaving and transferring ownership are separate,
  deliberate operations.
- An organization always has at least one active owner. The last one cannot
  be demoted, suspended, removed, or leave. The services refuse first; the
  database enforces it independently (see
  [The ownership invariant](database.md#the-ownership-invariant)).
- Nobody is invited as an owner. Ownership is only ever given to an existing
  member, by an owner.
- Transferring ownership makes the chosen member an owner and the caller an
  admin, in one transaction.
- Transferring ownership, promoting a member to owner, and deleting an
  organization require a sign-in within the last 10 minutes. (Promotion was
  added to this list in 1.0.0: making someone an owner through the role
  control has the same effect as a transfer and now meets the same check.)

## How a change is authorized

Every administrative change runs in a transaction that first takes a row
lock on the organization
([`withOrganizationLock`](../src/server/organizations/transaction.ts)), then
re-reads the actor's membership. Two consequences:

- **Decisions use current state.** The role and status used for authorization
  are the ones read under the lock, not the ones in the context loaded at the
  start of the request. A member demoted or suspended a moment ago has
  already lost the authority.
- **Invariants hold under concurrency.** Changes to one organization run one
  after another. Two owners demoting each other at the same instant cannot
  both succeed. The integration tests prove this, and fail if the lock is
  removed.

Each change writes an audit entry in the same transaction. Entry contents are
restricted by a strict schema per action (ids, role names, names of changed
settings), and the table rejects UPDATE, DELETE and TRUNCATE.

## Slugs

Lowercase letters, digits and single hyphens, 3 to 48 characters, enforced by
the form, the schema, the service and a database CHECK. Slugs that match an
application route (or are reserved for future ones) are refused. A slug
cannot be changed after creation.

## Route classes

Organizations share the root of the URL space with the application's own
routes, so the first path segment decides who may reach a page. That decision
lives in one typed table, [`src/config/routes.ts`](../src/config/routes.ts):

| Class | Routes | Enforced by the proxy as |
| ----- | ------ | ------------------------ |
| `public` | `/`, `/sign-in`, `/sign-up`, `/verify-email`, `/forgot-password`, `/reset-password`, `/invite`, `/design-system` | passed through |
| `authenticated` | `/organizations`, `/account` | needs a session cookie; organization membership plays no part |
| `tenant` | everything else: `/<slug>/…` | session and active membership verified against the database; otherwise 404 |
| `unproxied` | `/api` | not a page; route handlers authenticate themselves |

- **Unknown paths fail closed.** Anything not in the table is a tenant path,
  the strictest class: sign-in when signed out, 404 when signed in.
- **A forgotten route fails a test, not a user.** A unit test compares the
  table with the `src/app` directory in both directions, so a new top-level
  route without a class (or a stale entry) fails `npm test` with a message
  naming it.
- **One list.** The proxy and the reserved-slug list are both derived from
  the table, so a route's name can never be taken by an organization.

The page-level checks (`requireSession`, `requireTenant`) remain the
authorization boundary; the proxy makes the outcome visible in the HTTP
status before rendering starts.

## Deleting an organization

Deletion is a soft delete: the row is marked, every lookup ignores it, and it
becomes unreachable at once for everyone including its owner. Nothing is
cascaded or erased, members and audit trail are retained, and the slug stays
taken. The schema has no suspended state for organizations; only deletion is
implemented. Pending invitations are revoked in the same transaction.

## Limits on creating organizations

Two independent limits ([`limits.ts`](../src/server/organizations/limits.ts)):

| Limit | Value | Counted | Stops |
| ----- | ----- | ------- | ----- |
| Per user | 5 organizations in a rolling 24 hours | from the append-only audit trail, inside the creation transaction, under a per-user advisory lock | one account creating organizations in bulk, from any number of sessions or addresses |
| Per client address | 10 attempts in 10 minutes, successful or not | in the `rate_limits` table, one atomic statement | many accounts on one address; probing for taken slugs |

The per-address limit is keyed by the address alone, so it is shared by every
user and every organization behind that address, and it does not depend on
any other lock: an attempt is counted the moment it arrives, even while its
creation waits. A refused attempt creates nothing and uses none of the user's
daily allowance. Both limits are enforced in one service call
(`createOrganizationForClient`).

Deleting an organization, or handing it over and leaving, does not give the
allowance back. Neither limit is a lockout: nothing else the user does is
affected, and the refusal is a generic "too often" message. The client
address comes from the same trusted resolver as the sign-in limits
([Client IP and reverse proxies](authentication.md#client-ip-and-reverse-proxies)).

## Invitations

An owner or admin invites an email address with a role
([`invitations.ts`](../src/server/organizations/invitations.ts)). The recipient
gets a link to `/invite?token=…`, valid for 7 days.

**Tokens.** 32 random bytes, base64url. Only the SHA-256 digest is stored, so
a database read does not yield a usable link. The token appears in the email
and in the URL of the invitation page, and nowhere else: not in logs, audit
entries, API responses or errors.

**Opening the link does nothing.** The page only reads. Joining requires a
signed-in user to submit the Accept form, so mail scanners and link
previewers that fetch the URL cannot accept on anyone's behalf. The page is
`noindex` and sends `Referrer-Policy: no-referrer`.

**Locking.** Every invitation operation (invite, resend, revoke, accept,
decline) takes the organization row lock first and then a transaction-scoped
advisory lock on (organization, normalized email), always in that order. The
order matters: each operation also writes an audit entry, whose foreign key
takes a share lock on the organization row, so an operation that took the
address lock first would deadlock against one that held the organization row.
Because all five hold the organization row lock, changes to one
organization's invitations already run strictly one after another; the
address lock is a second, narrower layer and the partial unique index a
third. (Mutation testing confirms it: removing the address lock alone changes
no outcome, removing the organization lock does.)

**Accepting** runs in one transaction under those locks, then checks, against
current database state:

1. the invitation is pending, unexpired, still carries this token (a resend
   replaces it), and its organization is not deleted;
2. the signed-in account's email is verified and equals the invited address;
3. the inviter is still an active member who may invite that role. An
   invitation from someone since demoted, suspended or removed is closed and
   grants nothing;
4. the user is not suspended in that organization.

The status then changes with a conditional update
(`… WHERE status = 'PENDING' AND expires_at > now`), so any number of
simultaneous acceptances produce exactly one membership. Organization, role
and address all come from the invitation row; the request supplies only the
token, and the user id comes from the session.

| Who accepts | Result |
| ----------- | ------ |
| Not a member | Joins with the invited role |
| Previously removed | Reactivated with the invited role, not their former one |
| Already an active member | Invitation is used up; their role is **not** changed |
| Suspended | Refused; the invitation is revoked |

**Duplicates and resending.** One pending invitation per address per
organization, guaranteed by a partial unique index and reached through a
transaction-scoped advisory lock on (organization, normalized email).
Invitations past their expiry are marked `EXPIRED` under that lock before
anything is created or resent, so a stale one never blocks a new one.
Inviting an address that already has a pending invitation with the same role
resends it; with a different role it is refused rather than overwritten. A
resend issues a new token (the old link stops working) and a new 7-day
expiry. Limits: one send per minute and five sends per invitation, plus 20
invitation emails per member per 10 minutes.

**Email** is sent after the transaction commits, never inside it. If delivery
fails the invitation still exists and is consistent; the inviter is told, and
a resend issues a fresh link.

**One answer for every dead link.** Unknown, malformed, expired, revoked,
declined and used tokens, and invitations to deleted organizations, all show
the same page and return the same error.

**Audit.** `invitation.created`, `.resent`, `.revoked` (with the reason),
`.accepted` (with the outcome), `.declined` and `.expired` are recorded with
the invitation id and role only: never the token, its hash, or the invited
address.

## Known limitations

See [Known limitations: Organizations and access control](known-limitations.md#organizations-and-access-control).
