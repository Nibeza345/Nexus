# NEXUS — Business Operations Platform

A multi-tenant SaaS platform for running an organization: people, projects,
tasks, invoices, expenses and analytics, with role-based access control and
strict per-organization data isolation.

> **Status:** authentication, organizations with role-based access and
> invitations, projects and tasks, employees and departments, financial
> management (clients, invoices, manual payments, expenses), analytics with
> CSV exports, and in-app notifications with an activity timeline are built
> and tested. See [Roadmap](#roadmap).
>
> NEXUS does not integrate with banks or payment gateways, and is not
> accounting software. See [Finance](#finance).

## Stack

| Area       | Choice                                                    |
| ---------- | --------------------------------------------------------- |
| Framework  | Next.js 16 (App Router, Cache Components), React 19       |
| Language   | TypeScript 6, strict + `noUncheckedIndexedAccess`         |
| UI         | Tailwind CSS 4, shadcn/ui (Base UI), Lucide, Recharts 3   |
| Database   | PostgreSQL 17, Prisma 7 with the `pg` driver adapter      |
| Auth       | Better Auth 1.7 (identity only), Argon2id, Nodemailer     |
| Validation | Zod 4                                                     |
| Testing    | Vitest 5 (unit), Playwright (end-to-end)                  |
| Runtime    | Node.js 24 LTS                                            |

### Version decisions worth knowing

- **Prisma is pinned to 7.x.** npm's `latest` tag pointed at an 8.0 release
  candidate when the project started.
- **TypeScript is pinned to 6.0.** `typescript-eslint` does not yet support
  TypeScript 7.
- **ESLint stays on 9.** The plugins bundled with `eslint-config-next` do not
  yet declare support for ESLint 10.
- **Better Auth instead of Auth.js.** Auth.js v5 never left beta and its
  Credentials provider cannot use database sessions. Better Auth handles
  identity only; organizations, membership and RBAC are implemented in this
  codebase.

## Getting started

Prerequisites: Node.js 24 (`nvm use` reads `.nvmrc`), Docker Desktop.

```bash
cp .env.example .env     # development defaults work as-is
npm install              # also generates the Prisma client
npm run services:up      # starts PostgreSQL and Mailpit in Docker
npm run db:deploy        # applies the migrations
npm run dev              # http://localhost:3000
```

Verify it works:

- <http://localhost:3000> shows **Database: Connected** under System status.
- <http://localhost:3000/api/health> returns `{"status":"ok","database":"up",...}`.
- <http://localhost:3000/design-system> shows the design tokens and components;
  the theme menu in the header switches light, dark and system.
- <http://localhost:3000/sign-up> creates an account. The confirmation email
  lands in Mailpit at <http://localhost:8026>; nothing is sent to real
  addresses in development. After confirming you can create an organization.

The database listens on host port **5434** (not 5432) to avoid clashing with
other PostgreSQL instances. Change `POSTGRES_PORT` and `DATABASE_URL` in
`.env` together if you need a different port.

## Scripts

| Command               | Purpose                                              |
| --------------------- | ---------------------------------------------------- |
| `npm run dev`         | Development server                                   |
| `npm run build`       | Production build                                     |
| `npm run start`       | Serve the production build                           |
| `npm run lint`        | ESLint                                               |
| `npm run typecheck`   | Generate route types, then `tsc --noEmit`            |
| `npm run test`        | Unit tests (Vitest, no database)                     |
| `npm run test:integration` | Integration tests against a real PostgreSQL database |
| `npm run test:e2e`    | End-to-end tests against a production build          |
| `npm run check`       | Lint + typecheck + unit tests                        |
| `npm run services:up` | Start PostgreSQL and Mailpit                         |
| `npm run services:down` | Stop them (data is kept in a Docker volume)        |
| `npm run db:up`       | Start PostgreSQL only                                |
| `npm run db:down`     | Stop all containers                                  |
| `npm run db:validate` | Validate `schema.prisma`                             |
| `npm run db:migrate`  | Create a migration in development (see below)        |
| `npm run db:deploy`   | Apply pending migrations (local, CI, production)     |
| `npm run db:status`   | Show applied and pending migrations                  |
| `npm run db:studio`   | Prisma Studio                                        |

## Testing

| Suite       | Location                 | Needs               | What it covers |
| ----------- | ------------------------ | ------------------- | -------------- |
| Unit        | `src/**/*.test.ts`       | nothing             | Pure logic |
| Integration | `tests/integration/`     | `npm run db:up`     | The schema, constraints and triggers, and every service (organizations, members, invitations, limits, projects, departments, finance) with its concurrency and cross-tenant cases, on a real database |
| End-to-end  | `tests/e2e/`             | `npm run services:up` | A production build in a browser, with real emails read from Mailpit |

Integration tests never touch the development database. Before each run they
drop and recreate a separate database named after yours with a `_test` suffix
(`nexus_test`), then build it with `prisma migrate deploy`, so every run also
proves that the migrations work from an empty database. The suffix is
enforced in code.

End-to-end tests are just as isolated: they build the app, serve it on port
3100, and use their own database (`nexus_e2e`), also rebuilt every run. They
need, the first time, `npx playwright install chromium`.

They run two tests at a time by default. Each worker is a browser, and many
tests sign in several users at once, so more workers need noticeably more
memory. To choose another number, set `PLAYWRIGHT_WORKERS` to a positive
whole number (`PLAYWRIGHT_WORKERS=4 npm run test:e2e`; in PowerShell,
`$env:PLAYWRIGHT_WORKERS = 4` first). An invalid value stops the run with a
message. In CI, where `CI` is set, Playwright's own default applies unless
the variable is given.

## Environment variables

All server configuration is declared and validated in
[`src/lib/env.ts`](src/lib/env.ts). A missing or malformed variable fails with
a message naming every problem. Validation runs when the server starts
([`src/instrumentation.ts`](src/instrumentation.ts)), so a misconfigured
deployment exits immediately instead of failing on its first request.
`next build` needs no runtime configuration. `.env.example` is the documented
template; `.env` is git-ignored.

| Variable            | Used by            | Notes                                  |
| ------------------- | ------------------ | -------------------------------------- |
| `APP_URL`           | app                | Public base URL, no trailing slash. Must be https in production (except localhost) |
| `DATABASE_URL`      | app, Prisma CLI    | `postgresql://` connection string      |
| `AUTH_SECRET`       | app                | Signs sessions and verification links; 32+ characters. The example value is refused in production |
| `AUTH_PROXY_SECRET` | app                | Secret your reverse proxy sends; 32+ characters. See [Client IP and reverse proxies](#client-ip-and-reverse-proxies) |
| `AUTH_TRUSTED_PROXIES` | app             | Proxy IPs or CIDR ranges |
| `AUTH_IP_HEADER`    | app                | Header carrying the client IP. Default `x-forwarded-for`. Production requires at least one of these three |
| `SMTP_HOST`, `SMTP_PORT` | app           | Default to Mailpit in development; required in production |
| `SMTP_USER`, `SMTP_PASSWORD` | app       | Optional; set both or neither          |
| `SMTP_SECURE`       | app                | `true` for implicit TLS (port 465)     |
| `EMAIL_FROM`        | app                | Sender address; required in production |
| `POSTGRES_USER`     | docker-compose     | Local database only                    |
| `POSTGRES_PASSWORD` | docker-compose     | Local database only                    |
| `POSTGRES_DB`       | docker-compose     | Local database only                    |
| `POSTGRES_PORT`     | docker-compose     | Host port, default 5434                |

## Authentication

Better Auth handles identity only: credentials, sessions, email verification
and password reset. Organizations, membership and permissions are NEXUS code
(later milestones). The whole configuration is one function,
[`createAuthOptions`](src/server/auth/options.ts), which the integration
tests run unchanged against a real database.

| Area | Behaviour |
| ---- | --------- |
| Passwords | Argon2id (19 MiB, 2 iterations). 12 to 128 characters, no composition rules |
| Registration | No session until the email is confirmed. Registering an existing address gives the same response and emails the real owner instead |
| Email verification | The emailed link opens a page with a button; the address is confirmed on that POST, never on a GET. Better Auth's own `GET /api/auth/verify-email` is disabled (404), so a mail scanner that fetches links, or even calls the auth API with the token, changes nothing |
| Sign-in | A wrong password and an unknown email are indistinguishable |
| Sessions | Database-backed, 7 days, sliding. No cookie cache, so revocation is immediate. Listed and revocable per device |
| Cookies | `HttpOnly`, `SameSite=Lax`, `Path=/`; over https also `Secure` with the `__Secure-` name prefix |
| Password reset | Token stored as a SHA-256 digest, valid 1 hour, single use. Reset revokes every session, atomically with the password write |
| Password change | Requires the current password and always signs out other devices |
| Rate limiting | Per client IP and endpoint, counted in PostgreSQL so it holds across instances. Sign-in: 5 per minute. No per-account lockout, by decision: it would let an attacker lock a user out |
| Browser state | Password fields clear themselves when their page is left. After sign-out, expiry or revocation, the signed-out page reloads the document so no signed-in page remains in memory |
| CSRF | Origin checks on every state-changing request, enabled in all environments |
| Errors | Mapped to a closed list of messages. No library, database or stack detail reaches a client |

**How requests flow.** Forms post to Server Actions
([`src/features/auth/actions.ts`](src/features/auth/actions.ts)), which
validate with Zod and call `dispatchAuth()`. That function sends the request
through Better Auth's HTTP handler in-process rather than calling its API
directly, because the handler is where rate limiting, origin checks and
request hooks run. The same handler is also served at `/api/auth/*`. Both
paths enter through `authHandler()`, which attributes the request to a client
address first. The one exception is confirming an email, which is a
server-side call from the confirmation page's action and has no HTTP route.

**Reading the session.** Use `getSession()` or `requireSession()` from
[`src/server/auth/session.ts`](src/server/auth/session.ts). They check the
database on every request and never expose the session token. Because they
read request headers, a component that calls them must render inside
`<Suspense>`. `src/proxy.ts` redirects requests that have no session cookie
at all, as a shortcut; it is not the security boundary.

### Client IP and reverse proxies

Rate limits are per client IP address, and the same address is recorded on
each session. The application has to be told where that address comes from,
because it cannot find out for itself:

- It never sees the TCP connection. Next.js fills `X-Forwarded-For` from the
  socket **only when the header is absent**. If a client sends the header,
  Next.js passes the client's value through unchanged.
- So a forwarded header is client input unless something in front of the app
  controls it.

NEXUS therefore resolves the address itself
([`src/server/auth/client-ip.ts`](src/server/auth/client-ip.ts)) and only
uses an address the configured trust model vouches for. Anything else is
"unattributed": every client-supplied IP header is dropped and all
unattributed requests share **one** rate-limit bucket, so a client that
cannot be identified can never give itself a fresh bucket.

| Setting | Meaning |
| ------- | ------- |
| `AUTH_PROXY_SECRET` | A secret your proxy adds as `X-Nexus-Proxy-Secret`. The IP header is believed only on requests that carry it. **The only setting that stops a client who reaches the app directly, bypassing the proxy.** Recommended |
| `AUTH_TRUSTED_PROXIES` | Addresses or CIDR ranges of your proxies. The client is the right-most entry in the header that is not one of them, so entries a client forged in front are ignored. Needed when the proxy appends to the header or there is more than one proxy |
| `AUTH_IP_HEADER` | The header to read. Default `x-forwarded-for`. Set it to your platform's header (for example `cf-connecting-ip`) when the platform overwrites one |

**In production at least one of these must be set, or the application
refuses to start.** That is deliberate: the alternative would be to silently
trust whatever a client sends. An invalid entry in `AUTH_TRUSTED_PROXIES`
(a typo, a hostname) also stops startup rather than being ignored.

What each configuration does and does not guarantee:

| Configuration | A client forges entries in the header | A client connects directly to the app |
| ------------- | -------------------------------------- | -------------------------------------- |
| Nothing (development only) | A single forged address is accepted | Accepted |
| `AUTH_TRUSTED_PROXIES` | Ignored | **Not detected.** Block direct access at the network level |
| `AUTH_PROXY_SECRET` | Ignored if the proxy overwrites the header; otherwise combine with trusted proxies | Unattributed: shares the single bucket |
| Both | Ignored | Unattributed |

Malformed values (`203.0.113.7:443`, a hostname, a list with one bad entry)
are never trusted, with any configuration.

#### Example: nginx in front of the app

The usual deployment: nginx terminates TLS and proxies to the Next.js server
on a private port. This configuration overwrites the header with the address
nginx itself saw and adds the secret, so the client address is correct and
cannot be forged, whether a client tampers with headers or reaches the app
port some other way.

```nginx
upstream nexus {
  server 127.0.0.1:3000;
}

server {
  listen 443 ssl;
  server_name nexus.example.com;
  # ssl_certificate ...; ssl_certificate_key ...;

  location / {
    proxy_pass http://nexus;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;

    # Overwrite, never append: $remote_addr is the peer nginx accepted the
    # connection from, which a client cannot influence.
    proxy_set_header X-Forwarded-For $remote_addr;

    # Proves to the app that the request came through this proxy.
    proxy_set_header X-Nexus-Proxy-Secret "paste-the-same-value-as-AUTH_PROXY_SECRET";
  }
}
```

```bash
# Application environment
APP_URL=https://nexus.example.com
AUTH_PROXY_SECRET=<openssl rand -base64 32>   # same value as in nginx
# AUTH_IP_HEADER defaults to x-forwarded-for
```

Also bind the app to a private interface (`next start --hostname 127.0.0.1`)
or firewall its port. The secret makes a direct connection harmless for rate
limiting, but there is no reason to expose the port at all.

Variations:

- **nginx appends** (`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`),
  or nginx sits behind a load balancer: set `AUTH_TRUSTED_PROXIES` to the
  proxy and load balancer addresses, e.g. `10.0.0.0/8`, and keep the secret.
  If nginx is behind another proxy, also configure nginx's `real_ip` module
  so `$remote_addr` is the client.
- **A platform that sets its own header** (Cloudflare's `CF-Connecting-IP`,
  for example): set `AUTH_IP_HEADER` to it, and make sure the origin accepts
  traffic only from that platform, since anyone who can reach the origin
  directly can send the header too.

### Known limitations

- Session tokens are stored unhashed in the `sessions` table (Better Auth
  has no option for this). Database read access allows session hijacking.
- Email-verification links are signed tokens, not database rows: they cannot
  be revoked during their 1-hour life, and rotating `AUTH_SECRET` invalidates
  outstanding ones.
- Rate limits are per IP only. There is no CAPTCHA, multi-factor
  authentication, SSO or breached-password check yet.
- The confirmation button stops scanners that fetch links or run page
  scripts. A scanner that renders the page and clicks buttons could still
  confirm an address; no link-based flow can rule that out.
- A device whose session is revoked elsewhere keeps showing the page it had
  already loaded until its next request, which is refused.
- Without `AUTH_PROXY_SECRET`, the app cannot tell a request that came
  through the proxy from one that reached its port directly.

## Organizations and access control

Every organization lives at `/<slug>`. A user can belong to several, with a
different role in each.

### Tenant context

A `TenantContext` is proof that a specific user is, right now, an active
member of a specific organization, with their current role. Every
tenant-scoped operation takes one as its first argument.

- **One way to get it.** `requireTenant(slug)` in pages and actions, which
  takes the user from the session and the membership from PostgreSQL on every
  request ([`src/server/tenant/`](src/server/tenant/)). Nothing from the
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
  [`src/proxy.ts`](src/proxy.ts) therefore verifies the session and the
  membership against the database
  ([`tenantGate`](src/server/tenant/gate.ts)) and answers 404 itself. This is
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

### Roles

`OWNER > ADMIN > MANAGER > EMPLOYEE`. All rules live in two pure modules,
[`src/server/rbac/roles.ts`](src/server/rbac/roles.ts) and
[`permissions.ts`](src/server/rbac/permissions.ts); application code never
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
  [The ownership invariant](#the-ownership-invariant)).
- Nobody is invited as an owner. Ownership is only ever given to an existing
  member, by an owner.
- Transferring ownership makes the chosen member an owner and the caller an
  admin, in one transaction.
- Transferring ownership and deleting an organization require a sign-in
  within the last 10 minutes.

### How a change is authorized

Every administrative change runs in a transaction that first takes a row
lock on the organization
([`withOrganizationLock`](src/server/organizations/transaction.ts)), then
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

### Slugs

Lowercase letters, digits and single hyphens, 3 to 48 characters, enforced by
the form, the schema, the service and a database CHECK. Slugs that match an
application route (or are reserved for future ones) are refused. A slug
cannot be changed after creation.

### Route classes

Organizations share the root of the URL space with the application's own
routes, so the first path segment decides who may reach a page. That decision
lives in one typed table, [`src/config/routes.ts`](src/config/routes.ts):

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

### Deleting an organization

Deletion is a soft delete: the row is marked, every lookup ignores it, and it
becomes unreachable at once for everyone including its owner. Nothing is
cascaded or erased, members and audit trail are retained, and the slug stays
taken. The schema has no suspended state for organizations; only deletion is
implemented. Pending invitations are revoked in the same transaction.

### Limits on creating organizations

Two independent limits ([`limits.ts`](src/server/organizations/limits.ts)):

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
([Client IP and reverse proxies](#client-ip-and-reverse-proxies)).

### Invitations

An owner or admin invites an email address with a role
([`invitations.ts`](src/server/organizations/invitations.ts)). The recipient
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

### Known limitations

- Isolation between organizations is enforced by the application and by
  composite foreign keys, not by PostgreSQL row-level security.
- A signed-in user can learn whether a slug is taken by trying to create an
  organization with it. That is inherent to choosing your own address.
- An inviter learns that an address already belongs to a member of their own
  organization ("already a member"). They can see the member list anyway.
- Someone invited without an account signs up, confirms their email, and then
  opens the invitation link again; sign-up does not carry them back to it.
- Anyone holding an invitation link can decline it, and can see the
  organization's name, the inviter's name and a masked form of the address.
- Expired invitations are marked `EXPIRED` when next touched (a new
  invitation to that address, or an attempt to accept), not by a scheduled
  job. Until then
  they are stored as `PENDING` and displayed as expired; they can never be
  accepted.
- If an invitation email cannot be delivered, that send still counts toward
  the invitation's five.

## Projects and tasks

Each organization manages its own projects, and tasks inside them, at
`/<slug>/projects` and `/<slug>/tasks` ("My tasks").

**Projects** have a name, description, status (`Planned`, `Active`,
`On hold`, `Completed`), a start date, an optional due date, a lead, and
members. **Tasks** have a title, description, status (`To do`,
`In progress`, `In review`, `Done`, `Cancelled`), priority (`Low`, `Medium`,
`High`, `Urgent`), an optional due date, an optional assignee, and their
creator. Both record when they were created and last updated.

### Permissions

Access depends on the organization role and on the person's relation to the
project (its lead, a member of it, or neither), both read from the database
when the decision is made. The rules are one pure module,
[`src/server/rbac/projects.ts`](src/server/rbac/projects.ts).

| Capability | Owner | Admin | Manager | Employee |
| ---------- | :---: | :---: | ------- | -------- |
| See a project and its tasks | all | all | those they lead or are on | those they are on |
| Create a project | ✓ | ✓ | ✓, as its lead | |
| Edit details and status | ✓ | ✓ | if lead | |
| Change the lead | ✓ | ✓ | | |
| Add and remove project members | ✓ | ✓ | if lead | |
| Archive and restore | ✓ | ✓ | | |
| Create, edit, assign and cancel tasks | ✓ | ✓ | if on the project | |
| Change a task's status | ✓ | ✓ | if on the project | their own assigned tasks, not to or from `Cancelled` |

Rules on top of the table:

- A project the viewer may not see is **not found**, exactly like one that
  does not exist or belongs to another organization. The same holds for
  tasks, which are only reachable through their project. This is a real
  **HTTP 404**: the proxy's gate checks the project (and task) named in the
  path before rendering, with the same function the services use, so the
  status, body and headers are the same in every one of these cases.
  Signed-out visitors are sent to sign-in whatever the path names.
- The lead must be an active manager, admin or owner, and is always on the
  project. They cannot be removed from it until another lead is chosen. That
  the lead is on the project and is an active member is enforced by the
  database as well (see [The project lead invariant](#the-project-lead-invariant)).
- **When a lead stops being active.** Suspending or removing a member who
  leads projects hands those projects, in the same transaction, to the owner
  or admin doing it, who can then choose a permanent lead. Suspension stays
  immediate. A lead cannot *leave* the organization until someone else leads
  their projects.
- **Project membership does not outlive organization membership.** Someone
  removed from the organization, or who leaves it, is taken off every
  project and their tasks become unassigned. If they are invited back later
  they start with no projects. Suspension is temporary and changes nothing:
  reactivating someone puts them back where they were.
- A task can only be assigned to an active person on its project.
- An **archived** project is read-only for everyone until an owner or admin
  restores it, and its tasks leave "My tasks".
- Consistent with the rest of the model: owners and admins administer
  everything in the organization; managers act inside projects they belong
  to; employees act on work assigned to them. Roles are re-read under the
  organization lock for every change, as for members and invitations.

### Nothing is deleted

- Projects are **archived**, not deleted: hidden from the default list,
  read-only, fully restorable.
- Tasks are **cancelled**, not deleted.
- Taking someone off a project unassigns their tasks in that project (and
  only that one) in the same transaction, and records how many. The tasks
  stay.
- Every foreign key is `RESTRICT`: no delete cascades into projects, project
  members or tasks.

### What the database guarantees

Independently of the application (migrations
[projects_and_tasks](prisma/migrations/20261130144523_projects_and_tasks/migration.sql)
and
[project_lead_invariant](prisma/migrations/20261130200456_project_lead_invariant/migration.sql)):

- A project's lead and creator, a project member, and a task's creator are
  members of the **same organization** (composite foreign keys).
- A task's project is in the same organization, and its **assignee is on
  that project**: the assignee is a foreign key into the project's own member
  list, so "assigned to someone outside the project" cannot be stored.
- A project member with assigned tasks cannot be removed until they are
  unassigned; a project with members or tasks cannot be deleted.
- Names and titles are not blank; a project is not due before it starts;
  `completed_at` is set exactly when a task is `Done`.
- `organization_id` is immutable on all three tables.

#### The project lead invariant

*For every project, at commit: the lead is one of the project's own members,
and an `ACTIVE` member of the organization.* Whoever writes to the database.

- **The lead is on the project.** A composite foreign key from
  `projects (organization_id, id, lead_member_id)` to the project's own member
  list. It is declarative, so PostgreSQL handles concurrent changes itself,
  and it carries `organization_id`, so a lead from another organization
  cannot match. It also stops the current lead being taken off the project.
- **Deferred.** A project needs its lead's membership and a membership needs
  its project, so the key is `DEFERRABLE INITIALLY DEFERRED`: both rows are
  written in one transaction and checked at commit. For the same reason a
  lead can be replaced, and the old lead taken off the project, in one
  transaction, in any order. (PostgreSQL cannot defer `ON DELETE RESTRICT`,
  so this one key is `NO ACTION`: the delete is still refused, at commit. The
  schema contract allow-lists it by name; every other key must be `RESTRICT`.)
- **The lead is active.** This depends on another table's status column, so
  it is a deferred constraint trigger on both tables (SQLSTATE `NX004`): a
  project cannot be given a suspended or removed lead, and a member who leads
  a project cannot be suspended or removed unless the project is handed on in
  the same transaction.
- **Safe under concurrency.** Making M a lead and suspending M at the same
  moment could each pass a check that looked only at its own side. The
  project-side check therefore takes a share lock on M's membership row,
  which a status change cannot hold at the same time: whichever commits
  second sees the other and is refused (or, under `REPEATABLE READ`, fails
  with a serialization error). The tests build both orders of that race.

The migration is additive. Its only possible data change is to add a missing
membership row for a lead who was not on their own project; if any project
were led by an inactive member it would stop and say so rather than choose a
replacement.

### Audit

`project.created`, `.updated`, `.lead_changed`, `.archived`, `.restored`,
`.member_added`, `.member_removed`, and `task.created`, `.updated`,
`.assigned`, `.status_changed` are written in the same transaction as the
change. Entries hold ids, enum values and the names of changed fields: never
a project name, a task title or a description.

### Known limitations

- All changes within one organization run one after another (the organization
  row lock). That is simple and safe, and ample at this scale; it is not
  per-project concurrency.
- That a lead holds the role of manager or above is checked by the services
  when a lead is chosen, not by the database. A lead later demoted to
  employee keeps the title with an employee's permissions until an owner or
  admin chooses another.
- When a lead is suspended or removed, their projects pass to whoever did it.
  That person may not want them; choosing a permanent lead is a manual step.
- A task cannot be moved to another project.
- A suspended member's project memberships and task assignments stay as
  they are (shown as inactive) until they are reactivated or a manager
  reassigns the work. They cannot be given new tasks meanwhile.
- Lists are capped (200 projects, 500 tasks) rather than paginated.
- Task descriptions are plain text. There are no comments, attachments,
  subtasks or notifications yet.

## Employees and departments

The employee directory is at `/<slug>/employees`, departments at
`/<slug>/departments`.

An **employee** is an organization membership: the same row the membership
services manage. The directory reads it and edits its **work profile**, which
is two fields on that row:

| Field | Notes |
| ----- | ----- |
| Job title | Optional, up to 120 characters |
| Department | Optional; one department of the same organization, not archived |

The work profile belongs to the membership, not to the user. Someone in two
organizations has two independent profiles, and neither organization can see
or change the other's. Nothing personal is stored: no address, date of
birth, identification number or phone number.

The directory shows name, email, role, job title, department, status and
date joined, and nothing from the authentication tables. It is searched by
name or email and filtered by department, role and status, sorted by name or
date joined, 25 per page, with all of that kept in the URL.

Search text is treated as text here and in every other search box (projects,
tasks, departments): SQL `LIKE` wildcards are escaped
([`searchTerm`](src/server/db/like.ts)), so `%` finds a literal percent sign
rather than everyone. Filter values that are not recognised are ignored.

A **department** has a name, an optional description, an optional manager,
and the people assigned to it. Names are unique within an organization
ignoring case ("Finance" and "finance" are one department); two
organizations may each have one.

### Permissions

| Capability | Owner | Admin | Manager | Employee |
| ---------- | :---: | :---: | :-----: | :------: |
| View the employee directory and employee details | ✓ | ✓ | ✓ | ✓ |
| See suspended and removed members in it | ✓ | ✓ | | |
| Edit job title, assign department | ✓ | ✓ | | |
| View departments | ✓ | ✓ | ✓ | ✓ |
| Create, edit, archive, restore, delete a department | ✓ | ✓ | | |
| Choose a department's manager | ✓ | ✓ | | |
| Change roles, suspend, remove, invite | existing policy | existing policy | | |

- **One implementation of the membership lifecycle.** Roles, suspension,
  reactivation, removal and invitations stay on the Members page and in the
  membership services. The directory does not duplicate them: the profile
  form, its schema and its service have no role or status field at all.
- **An admin may edit anyone's work profile**, the owner's included. A job
  title or department confers nothing, so the role hierarchy that protects
  role changes does not apply here.
- **A department manager is information, not authority.** Any active member
  can be named manager of a department. It grants no permission: a manager
  who is an employee remains an employee everywhere. No check in the
  application reads it.

### Department lifecycle

- **Archive** takes a department out of use and keeps it. Everyone assigned
  to it (suspended people included) must be moved first; nobody is moved
  automatically. Its manager designation is cleared as part of archiving, in
  the same transaction, and recorded. An archived department accepts no
  assignment, no manager and no edit, and is not offered when assigning
  people.
- **Restore** brings it back, without a manager.
- **Delete** is possible only when nobody is assigned. The row is removed;
  the audit trail keeps every entry about it, and the deletion records its
  name so the history stays readable.

### When membership changes

| Event | Departments they manage | Their department and job title |
| ----- | ----------------------- | ------------------------------ |
| Suspended | Left without a manager | Kept |
| Reactivated | Not restored | As they were |
| Removed, or leaves | Left without a manager | Cleared |
| Invited back after removal | Nothing restored | Empty |

All of it happens in the same transaction as the membership change. Nobody
is appointed manager in place of someone who leaves: who manages a department
is a decision, not a default. This sits alongside the existing rules
(projects led are handed to the acting admin; a removed member is taken off
their projects) and leaves the last-owner protection unchanged.

### What the database guarantees

Independently of the application
([migration](prisma/migrations/20261130213247_departments_and_work_profiles/migration.sql)):

- A member's department and a department's manager belong to the **same
  organization** (composite foreign keys, `RESTRICT`).
- Department names are unique per organization ignoring case (a unique index
  on `lower(name)`), not blank, and bounded; job titles are bounded.
- An archived department has no manager (a `CHECK`).
- **A department's manager is an active member** (`NX005`), and **nobody is
  assigned to an archived department** (`NX006`). Both span two tables, so
  they are deferred constraint triggers checked at commit. Each check locks
  the other table's row it depends on, so "name M manager" cannot race
  "suspend M", and "assign to D" cannot race "archive D": whichever commits
  second is refused. Being deferred, a manager can be suspended and their
  departments released, or a department emptied and archived, in one
  transaction in any order.
- A department with people assigned cannot be deleted, and a member who
  manages a department cannot be deleted.

### HTTP status

A department that does not exist or belongs to another organization, and an
employee who does not exist, belongs to another organization, or is hidden
from the viewer (suspended or removed, for managers and employees), all
answer a real **HTTP 404** from the same proxy gate as organizations and
projects, with identical responses. Signed-out visitors are sent to sign-in.

### Audit

`department.created`, `.updated`, `.manager_changed` (with the reason),
`.archived`, `.restored`, `.deleted`, and `employee.profile_updated`,
`employee.department_changed` are written in the same transaction as the
change. Entries hold ids, reasons and the names of changed fields. A
department's name is recorded when it is created or deleted; a job title
never is.

### Known limitations

- A department has one manager and a person has one department. There is no
  hierarchy of departments.
- The manager does not have to belong to the department they manage.
- A department with more than 200 people shows the first 200 on its page and
  links to the directory for the rest.
- Search matches name or email as typed (case-insensitively); it is not
  fuzzy and does not search job titles.
- A member's own work profile is read-only to them unless they are an owner
  or admin.

## Finance

Clients, invoices, payments recorded by hand, expenses with an approval step,
and an overview of the totals. It lives under `/[orgSlug]/finance`.

> **What this is not.** NEXUS does not integrate with banks, card processors,
> mobile-money providers or payment gateways. It moves no money and verifies
> none: a "payment" is a record that someone typed in. It is not accounting
> software: there is no ledger, no double-entry bookkeeping, no revenue
> recognition, no exchange rates, no payroll and no recurring billing. It
> makes no claim of compliance with any accounting standard, tax law or
> regulation, in Rwanda or anywhere else. A tax rate on an invoice is a number
> the user enters; NEXUS does not know, suggest or check tax rates.

| Page | Path |
| ---- | ---- |
| Financial overview | `/[orgSlug]/finance` |
| Clients; one client | `/finance/clients`, `/finance/clients/[clientId]` |
| Invoices; new; one invoice; edit a draft; print view | `/finance/invoices`, `/new`, `/[invoiceId]`, `/[invoiceId]/edit`, `/[invoiceId]/print` |
| Expenses; new; one expense | `/finance/expenses`, `/new`, `/[expenseId]` |
| Expense categories | `/finance/expenses/categories` |

Services are in [`src/server/finance/`](src/server/finance); the rules that
depend on more than a role are in
[`src/server/rbac/finance.ts`](src/server/rbac/finance.ts); forms and Server
Actions are in [`src/features/finance/`](src/features/finance).

### Permissions

| | Owner | Admin | Manager | Employee |
| --- | :-: | :-: | :-: | :-: |
| See the overview, clients, invoices and payments | ✓ | ✓ | ✓ | – |
| Create and edit clients; archive and restore them | ✓ | ✓ | – | – |
| Create, edit, issue, void and delete (draft) invoices | ✓ | ✓ | – | – |
| Record and reverse payments | ✓ | ✓ | – | – |
| See every expense | ✓ | ✓ | ✓ | – |
| See, create, edit (draft) and submit one's own expenses | ✓ | ✓ | ✓ | ✓ |
| Approve or reject **another person's** expense | ✓ | ✓ | ✓ | – |
| Approve or reject **one's own** expense | – | – | – | – |
| Mark an approved expense paid | ✓ | ✓ | – | – |
| Manage expense categories | ✓ | ✓ | – | – |

Nobody reviews their own expense, whatever their role: the rule is in
`decideExpenseAction`, and again in a database `CHECK`. Being a department's
manager or a project's lead grants nothing here. Only the person an expense
belongs to can edit, submit, reopen or delete it; an owner cannot edit someone
else's draft.

Every write re-reads the actor's membership and role under the organization
lock and decides then. Buttons are shown or hidden as a convenience; a request
sent by hand gets the same answer the button would.

### Money

The strategy is in one file, [`money.ts`](src/server/finance/money.ts):

- An amount is an integer number of **minor units** (cents) in a `bigint`.
  All arithmetic is integer arithmetic. JavaScript `number` is never used for
  money, in calculations or in formatting.
- The database stores amounts as `NUMERIC(16,2)` (Prisma `Decimal`), and
  quantities as `NUMERIC(12,3)`. Amounts cross the application boundary as
  decimal strings.
- **Currencies** are ISO 4217 codes from a fixed list of 18, each with its
  number of minor-unit digits: 2 for most, 0 for JPY, RWF and UGX. An amount
  with more decimals than its currency has is **rejected, never rounded**
  (`10.005 USD` and `10.5 RWF` are errors). Three-decimal currencies (BHD,
  KWD, …) are not supported. A new invoice or expense takes the organization's
  currency; if that is not on the list, the forms say so instead of guessing.
- **Rounding** happens in exactly two places, both half-up: a line total
  (quantity × unit price, because a quantity may have three decimals), and the
  tax amount (rate × taxable amount). Everything else is addition and
  subtraction.
- **Currencies are never mixed or converted.** A payment carries its invoice's
  currency, and the database makes any other currency impossible (below). The
  overview reports each currency separately.
- Amounts are always displayed with their code, as `USD 1,234.50`. A symbol
  such as `$` does not say which dollar.
- Limits: amounts up to 9,999,999,999.99; quantities up to 999,999,999.999;
  100 lines per invoice; tax rates from 0 to 100% with three decimals.

An invoice is calculated as: line total = round(quantity × unit price);
subtotal = Σ line totals; taxable = subtotal − discount (a fixed amount, at
most the subtotal); tax = round(taxable × rate), or nothing when no rate is
entered; total = taxable + tax.

**Totals are never read from a request.** The forms, the schemas and the
services have no input for a line total, subtotal, tax amount, total, amount
paid, status, number or currency. Issuing recalculates from the stored lines.

### Clients

A client has a name and, optionally, a company name, email, phone, billing
address and internal notes. Nothing is unique: two clients may share a name or
an email address. A client is **never deleted**; archiving hides them from
pickers and refuses new invoices (and issuing a draft made out to them), and
leaves every existing invoice untouched. The audit log records which fields
changed, never their contents.

### Invoices

```
DRAFT ──issue──▶ ISSUED ──payment──▶ PARTIALLY_PAID ──payment──▶ PAID
  │                 │                       ▲  │
delete             void                     └──┴── a reversal moves it back
```

- A **draft** can be edited and deleted freely. It has no number.
- **Issuing** assigns the number, copies the client's name, company, email and
  billing address onto the invoice, and fixes its contents. It needs at least
  one line, a total above zero, an issue date, a due date on or after it, and
  a client who is not archived. Later edits to the client do not reach it.
- An **issued invoice is immutable.** Its client, dates, lines, figures,
  currency, number and notes cannot change: the service refuses, and so does
  a database trigger. To correct one, **void it and issue a new one**.
- **Void** is allowed only while nothing is paid against the invoice; payments
  are reversed first, so the history shows what happened to the money before
  it shows the invoice withdrawn. Voiding needs a reason, is permanent, and
  keeps the number.
- `ISSUED`, `PARTIALLY_PAID` and `PAID` are never chosen: they follow from the
  amount paid, in the service and in a `CHECK`.
- **Overdue is not a status.** It is derived when an invoice is read: money is
  still owed and the due date is before today (UTC). Due today is not overdue.

**Numbers** look like `INV-2026-000001`: the year of the issue date and a
sequence that runs per organization and does **not** restart each year, so a
number is unique in its organization without the year. The organization row
holds the next sequence number; issuing takes it with a single atomic
`UPDATE … SET next = next + 1 … RETURNING`, inside the organization lock, so
two invoices issued at once get consecutive numbers. It is never computed
from `MAX()`. A unique index on (organization, number) is the backstop.
Drafts take no number, so deleting a draft leaves no gap; a void invoice keeps
its number and it is never reused. (A gap can only arise if PostgreSQL itself
fails between the increment and the commit, which rolls both back together,
so in practice it cannot.)

**Printing.** The print view is an ordinary page laid out for paper; "Print or
save as PDF" opens the browser's print dialog, and the application chrome is
hidden from the output. It shows the organization's name, the client as
snapshotted, number, dates, currency, lines, subtotal, discount, tax, total,
payments recorded and the balance. It shows **no payment instructions and no
bank details**, because NEXUS stores none. There is no server-side PDF
renderer and no export endpoint: the print view is protected exactly like the
invoice page, by the same checks.

### Payments

A payment is an amount, a date, a method (bank transfer, cash, card, mobile
money, cheque, other), and an optional reference and note, recorded against
an issued invoice by an owner or admin. It states what the organization says
it received. Nothing is checked against a bank.

- The amount must be positive and **at most the outstanding balance**. There
  is no overpayment and no credit.
- The currency is the invoice's; there is no input for another.
- The date cannot precede the issue date or lie in the future.
- Recording a payment and updating the invoice's balance and status happen in
  one transaction.
- A payment is **never edited or deleted**. One recorded by mistake is
  **reversed**, with a required reason: the row stays, marked with who
  reversed it, when and why; it stops counting, and the invoice's balance and
  status move back. A reversal cannot be undone; record the payment again if
  it was right. The database enforces all of this.
- Do not enter card or account numbers in the reference field. It is free
  text and is not treated as a secret.

### Expenses

```
DRAFT ──submit──▶ SUBMITTED ──approve──▶ APPROVED ──mark paid──▶ PAID
  ▲                   │
  └────reopen──── REJECTED ◀──reject (with a reason)
```

An expense has a title, amount, date, category and, optionally, a vendor,
details and a receipt reference. It belongs to whoever created it; there is
no input for a submitter or a reviewer.

- Only a **draft** can be edited or deleted, and only by its owner.
- A **rejected** expense carries the reviewer's reason. Its owner reopens it
  as a draft, corrects it and submits it again; the rejection stays in the
  audit log.
- **Paid** is final. "Paid" records that the organization says it has paid;
  NEXUS transfers nothing.
- Two reviewers acting at once are handled one after the other: the second is
  told it has already been reviewed. Nothing is overwritten.
- **Receipts cannot be attached.** There is no file storage in NEXUS yet, and
  none was improvised: the receipt reference is a text field for a receipt
  number or where the paper is kept.

**Categories** have a name unique per organization ignoring case. A category
is never deleted: archiving stops new expenses using it, and expenses already
filed under it keep it.

An expense someone may not see answers exactly like one that does not exist.

### The overview

Seven figures per currency, each a single grouped aggregate computed by the
database on every request. No rows are loaded and nothing is cached.

| Figure | What it adds up | Basis |
| ------ | --------------- | ----- |
| Invoiced | totals of invoices issued (void excluded) | issue date in the period |
| Payments recorded | payments entered by hand (reversed excluded) | payment date in the period |
| Outstanding on invoices | total − paid, on invoices not fully paid | as of now |
| Of which overdue | the same, where the due date has passed | as of now |
| Expenses approved, not yet paid | approved expenses | expense date in the period |
| Expenses marked paid | paid expenses | day marked paid, in the period |
| Expenses awaiting approval | submitted expenses | as of now |

The period defaults to the current calendar year to date and is chosen with
two dates in the URL; days are UTC. Each figure links to the records behind
it. "Invoiced" is not revenue, "payments recorded" is not a bank balance, and
approved expenses are never counted as paid: an expense is in exactly one of
those two figures.

### Concurrency

Every finance write runs inside `withOrganizationLock`, the same transaction
helper the rest of the application uses: it takes a row lock on the
organization, re-reads the actor, and only then runs. Writes to one
organization's financial records therefore happen **one after another**, in a
single lock order (organization first), which is why none of these can
interleave or deadlock:

| Race | Outcome |
| ---- | ------- |
| Two payments for the same balance | the second is checked against what the first left, and refused if it no longer fits |
| Two invoices issued at once | consecutive numbers |
| Two reviews of one expense | the second finds it already reviewed |
| Approval and an edit of the same expense | whichever is second sees the other's result and is refused |
| Void and a payment | one wins; the other finds the invoice void, or paid |
| Archiving a category and filing under it | filed first, or refused |
| Archiving a client and issuing their invoice | issued first, or refused |

The lock serializes writes within one organization; different organizations
do not wait for each other. The database does not rely on it: the constraints
below hold for any writer, and the tests exercise the same races with raw SQL
that never takes the lock.

### What the database guarantees

Independently of the application
([migration](prisma/migrations/20261201100720_financial_management/migration.sql)):

- **Tenant isolation.** Every finance table has `organization_id` and the four
  tenant rules below. Invoice → client, item → invoice, payment → invoice,
  expense → category, and every member reference (creator, recorder,
  reverser, submitter, reviewer, payer) are composite foreign keys including
  the organization, all `ON DELETE RESTRICT`. A row cannot point into another
  organization, and nothing referenced by a financial record can be deleted.
- **One currency per invoice.** A payment references its invoice by
  (organization, invoice, **currency**), so a payment in another currency is
  a foreign-key violation.
- **Valid figures** (`CHECK`): currency is three capital letters; quantities
  are positive; prices, subtotals, discounts, tax and totals are not negative;
  the discount does not exceed the subtotal; total = subtotal − discount +
  tax; a tax amount needs a tax rate; `0 ≤ amount paid ≤ total`; payment and
  expense amounts are positive; the due date is not before the issue date.
- **Status follows the facts** (`CHECK`): a draft has no number, no issue
  timestamp and nothing paid; an issued invoice has a number in the
  `INV-YYYY-NNNNNN` form, dates, a client snapshot and a positive total;
  `ISSUED`, `PARTIALLY_PAID` and `PAID` match the amount paid; a void invoice
  has a reason and nothing paid. An expense's status matches its timestamps,
  reviewer and rejection reason in the same way.
- **Numbers are unique** per organization (unique index).
- **Nobody reviews their own expense** (`CHECK`: reviewer ≠ submitter).
- **Issued invoices are immutable** (`NX007`): once an invoice is not a draft,
  a trigger refuses changes to anything but its payment state and its
  voiding, refuses deleting it, and refuses adding, changing or removing its
  lines.
- **Payments are immutable** (`NX008`): a payment cannot be deleted or
  truncated, and the only update allowed is marking it reversed, once.
- **An invoice agrees with its rows** (`NX009`): at commit, a deferred trigger
  locks the invoice and checks that its subtotal equals the sum of its lines
  and its amount paid equals the sum of its payments that are not reversed.
  A payment inserted without updating the invoice, or the reverse, cannot
  commit.
- **A submitted expense's contents are fixed** (`NX010`): once it has left
  draft, its title, details, vendor, receipt reference, amount, currency,
  category and date cannot change, so what is approved and paid is what was
  filed. Only a draft can be deleted, the submitter never changes, and a paid
  expense cannot change at all.
- Category names are unique per organization ignoring case; names and free
  text are bounded and not blank.

### HTTP status

A client, invoice (including its edit and print views) or expense that does
not exist, belongs to another organization, or that the viewer's role may not
see answers a real **HTTP 404** from the proxy gate, the same response as any
other missing page; for an employee that covers every client and invoice and
everyone else's expenses. A forged Server Action aimed at such a record is
answered 404 before anything runs. List pages that a role may not use
(`/finance`, `/finance/invoices`, `/finance/clients` for an employee) answer
200 with an explanation and none of the data. Signed-out visitors are sent to
sign-in. A suspended or removed member loses all of it, their own expenses
included.

### Audit

Written in the same transaction as the change: `client.created`, `.updated`,
`.archived`, `.restored`; `invoice.created`, `.updated`, `.deleted`,
`.issued`, `.voided`; `payment.recorded`, `.reversed`; `expense.created`,
`.updated`, `.deleted`, `.submitted`, `.reopened`, `.approved`, `.rejected`,
`.paid`; `expense_category.created`, `.updated`, `.archived`, `.restored`.

Entries hold ids, currency codes, amounts, invoice numbers, payment methods
and the names of changed fields. They never hold notes, reasons (for a void,
a reversal or a rejection), payment references, descriptions, or a client's
name, email, phone or address: each action's metadata schema is strict and
has no such key.

### Known limitations

- No bank, card or payment-gateway integration, no automatic reconciliation,
  no money movement of any kind.
- Not accounting software; no claim of accounting, tax or regulatory
  compliance. Tax is one optional rate per invoice, entered by the user,
  applied after the discount. There are no per-line rates, no compound or
  inclusive taxes, and no tax reports.
- No currency conversion and no exchange rates. An organization that changes
  its currency keeps its old records in the old one; the overview shows each
  currency separately.
- Three-decimal currencies and currencies outside the supported list cannot
  be used.
- The discount is a fixed amount per invoice, not a percentage and not per
  line.
- No overpayments, credit notes or refunds. A wrong invoice is voided and
  reissued; a wrong payment is reversed and recorded again.
- A reversal cannot be undone, and neither can voiding, or marking an expense
  paid.
- No receipt attachments (there is no file storage yet).
- Invoices are not emailed to clients; they are printed or saved as PDF from
  the browser. The organization has no address, logo or tax number in its
  settings yet, so the printed invoice carries its name only.
- The invoice number format is fixed.
- Dates are calendar days in UTC; "overdue" and "today" do not yet follow the
  organization's time zone.
- No recurring invoices, no payroll, no inventory.
- Lists show 25 rows per page. A client's page shows their latest 25 invoices
  and links to the full list.
- Finance writes in one organization are serialized by the organization lock.
  That is simple and safe, and it would limit throughput for an organization
  issuing many invoices per second.

## Analytics

Figures, charts and CSV exports computed from the organization's own records
on every request. Nothing is stored for analytics: there are no summary
tables, no background jobs and no cache, so a figure can never be staler than
the page load, and can never outlive a change in who may see it.

| Page | Path |
| ---- | ---- |
| Overview | `/[orgSlug]/analytics` |
| Projects | `/analytics/projects` |
| Tasks; the task report behind the figures | `/analytics/tasks`, `/analytics/tasks/report` |
| Workforce | `/analytics/workforce` |
| Finance (or "My expenses") | `/analytics/finance` |
| CSV exports | `/analytics/export/projects`, `/tasks`, `/workforce`, `/finance` |

Services are in [`src/server/analytics/`](src/server/analytics); pages,
charts and shared pieces in [`src/features/analytics/`](src/features/analytics)
and `src/app/[orgSlug]/analytics/`. Charts are drawn with Recharts.

### Who sees what

Analytics has no rules of its own. Each section is derived from the rule that
already governs the records it counts
([`access.ts`](src/server/analytics/access.ts)), so **an aggregate never
includes a record its viewer could not open**.

| | Owner | Admin | Manager | Employee |
| --- | :-: | :-: | :-: | :-: |
| Projects and their tasks | all | all | led or a member of | a member of |
| Workload by assignee | everyone | everyone | everyone on those projects | own row only |
| Workforce section (active members) | ✓ | ✓ | ✓ | – |
| Suspended count; who joined and was removed | ✓ | ✓ | – | – |
| Invoices, payments, balances | ✓ | ✓ | ✓ | – |
| Expenses | all | all | all | own only |
| Export projects, tasks | ✓ | ✓ | ✓ (own scope) | ✓ (own scope) |
| Export workforce, finance | ✓ | ✓ | ✓ | – |

- Projects and tasks use `visibleProjects`, the filter the project list
  uses. A manager's or employee's figures are explicitly **their own view**,
  and the page says so.
- An employee can read the employee directory, but the analytics pages do not
  turn that into organization-wide intelligence: they get no workforce
  section, and workload shows only themselves. Asking the task report for
  another person's tasks narrows to their own.
- A manager cannot open suspended or removed members, so those figures are
  absent for them: shown as "Not available", never as zero.
- An employee gets expense figures for the expenses they filed, as on the
  expense list, and nothing about invoices.
- Being a department's manager or a project's lead adds nothing beyond what
  it already adds for the records.

Enforcement is in the services and the queries, not in what the page chooses
to render: a section the viewer may not have is not computed. The workforce
service and the workforce and finance exports refuse outright. Pages and
exports of an organization answer a real **404** to non-members, suspended and
removed members, and send signed-out visitors to sign-in, through the same
proxy gate as everything else; an export the viewer's role may not have, and
one that does not exist, are both 404. There are no Server Actions in this
module: it only reads.

### The period

One period applies to a whole page: last 7, 30 (the default) or 90 days, this
year, all time, or a custom range. It lives in the URL (`?range=7d`,
`?range=custom&from=…&to=…`), is carried between sections, and is resolved on
the server by one function
([`range.ts`](src/server/analytics/range.ts)) that every figure, chart, link
and export uses.

- A period is a pair of **UTC calendar days, both inclusive**, the same
  convention as the finance module. A timestamp belongs to the UTC day it
  falls on.
- Anything invalid is normalised, not trusted: an unknown preset or an
  impossible date falls back to the default; a reversed range is put the
  right way round; a range over ten years is cut at the start.
- **Comparisons** are with the period of equal length immediately before.
  "All time" has none. They are computed with integers
  ([`compare.ts`](src/server/analytics/compare.ts)). When the previous figure
  is zero there is no percentage: the change is reported as "new", not as
  100% or infinity; two zeros are "nothing in either period".
- Comparisons are neutral in colour, with an icon and words: whether "up" is
  good depends on the figure.
- Figures marked "as of today" do not depend on the period, and have no
  comparison: NEXUS keeps no history of past states to compare with.
- Charts over time use daily points up to a month, weekly up to half a year
  (weeks start on Monday) and monthly beyond, with at most 120 points; a
  period with nothing in it is drawn as zero, not left out.

### Definitions

Archived projects and their tasks are left out everywhere, as the project
list leaves them out.

| Figure | Definition | Counted by |
| ------ | ---------- | ---------- |
| Active / completed projects | the project's own status | as of today |
| Overdue projects | due date before today and not completed | as of today |
| Projects created | | creation time |
| Project progress | tasks done ÷ tasks not cancelled; none for a project without tasks | as of today |
| Open tasks | to do, in progress or in review | as of today |
| Overdue tasks | open and due before today (due today is not overdue) | as of today |
| Tasks created | | creation time |
| Tasks completed | tasks now done | completion time |
| Completion rate | done ÷ (all − cancelled) | as of today |
| Overdue rate | overdue ÷ open | as of today |
| Workload | open tasks per assignee, and how many are overdue | as of today |
| Active employees, by department, by role | active members | as of today |
| People joined / removed | | join time / removal time (and still removed) |
| Invoiced | issued invoices that are not void; never drafts | issue date |
| Payments recorded | payments entered by hand; reversed ones never count | payment date |
| Outstanding, overdue | total − paid on invoices not fully paid | as of today |
| Expenses submitted | everything that has left draft | submission time |
| Expenses approved | approved or since paid; never rejected | review time |
| Expenses paid | marked paid | time marked paid |

A project's status is never inferred from its tasks, nor progress from its
status. Cancelled tasks are neither completed work nor counted against the
completion rate. A task that was done and reopened no longer counts as
completed: the database keeps a completion time only while a task is done.

Not reported, because the data cannot support it honestly: **projects
completed over time** (a project records its status, not when it was
completed), **projects by department** (a project does not belong to one),
and **suspensions over time** (a suspension has no timestamp).

### Money

Financial analytics reuse the finance module's arithmetic and rules. Sums are
computed by PostgreSQL on `NUMERIC` columns and handled as integer minor
units. **Currencies are never added together, compared with each other or
converted**: every figure, comparison, chart and export row is per currency,
and a period with records in three currencies shows three independent sets.
Amounts always carry their currency code. The only floating-point numbers
are the positions of marks inside a chart; every amount that is read,
compared or exported is the exact decimal. "Invoiced" is not revenue and
"payments recorded" is not a bank balance.

### Drill-down

Every figure that can be listed links to the records behind it, and each
chart's rows link the same way (the bars are clickable; the table beside
every chart has the same links for keyboard and screen-reader users).

- Task figures open the **task report**, which is filtered by the same query
  the figure was computed with, and keeps the period.
- Project statuses open the project list filtered by that status.
- Workforce figures open the employee directory filtered by role, department
  or status, or the department list.
- Financial figures open the finance lists (outstanding, overdue, by status).

The project, employee and finance lists do not filter by date or currency, so
those links carry the status or view but not the period.

### Exports

Each export is a `GET` link that streams CSV for the selected period and
filters. They use the same service functions, scope and filters as the
screen, so a file contains what the page lists and nothing else.

- **Formula injection.** Any text cell whose first non-space character is
  `=`, `+`, `-` or `@`, or that starts with a tab or carriage return, is
  prefixed with an apostrophe so a spreadsheet reads it as text
  ([`csv.ts`](src/server/analytics/csv.ts)). Figures the application itself
  produces are exempt, so numbers stay numbers.
- **CSV syntax.** RFC 4180 quoting; a UTF-8 byte-order mark; CRLF line ends.
- **Bounded.** Rows are read and written in batches (500 tasks, 200
  projects), never as a whole table, and an export stops at 10,000 rows; the
  report page says when a list exceeds that.
- **No ids, no hidden fields.** Tasks: title, project, status, priority,
  assignee, dates. Projects: name, status, lead, dates, progress. Workforce:
  department and headcount only, naming nobody. Finance: one row per currency
  and period bucket, with the currency in its own column and exact amounts.
- The file name is built from the report's fixed name and the resolved dates;
  nothing a user typed reaches a response header. Responses are
  `Cache-Control: private, no-store`.

There is no PDF export.

### Charts and accessibility

Two chart forms: horizontal bars for a distribution (one series, one colour,
categories named on the axis) and lines over time (at most three series, each
with its own dash pattern as well as its colour, and a legend). The series
colours are a palette checked for colour-vision deficiency and contrast in
both themes. Every chart has an accessible label and the same data as a real
table beside it; an empty period is a sentence, not a blank chart. If a
section's figures cannot be computed, the page says so instead of showing
zeros.

### Performance

- Counts and sums are database aggregates (`GROUP BY` through Prisma, or one
  parameterised SQL statement per time series). No table is loaded to be
  counted in JavaScript.
- Every statement filters by organization, and by project visibility, in the
  database. The few statements written in SQL take the organization id and
  the list of visible project ids as bound parameters; that list comes from
  the same `visibleProjects` filter (owners and admins need none).
- Lists are paginated (25 rows), charts are capped (120 points; the 10 to 12
  largest categories), and each section is computed once
  per request and only if the viewer may have it.
- **No new indexes and no migration.** The existing indexes on
  `(organization_id, …)` cover these queries at the sizes NEXUS targets. If
  an organization grows to where the time-series queries are slow, the first
  step would be indexes on `tasks (organization_id, completed_at)` and
  `tasks (organization_id, created_at)`, added after looking at a real query
  plan.

### Known limitations

- "As of today" figures cannot be compared with the past, and a chart cannot
  show how many tasks were open on a past date: there is no history of states.
- Projects completed over time, projects by department and suspensions over
  time are not reported (see above).
- A reopened task is no longer counted as completed in the period it was
  first completed in.
- Days are UTC, not the organization's time zone.
- The finance, project and employee lists that figures link to are not
  filtered by period or currency.
- For a member who is not an owner or admin, time series cover at most the
  5,000 most recent projects they are on.
- Exports stop at 10,000 rows. The finance export is the per-period series,
  not a list of invoices.
- The page-level "could not be loaded" state replaces the whole section;
  there is no per-chart retry.

## Notifications and activity

Two different things that are easy to confuse, kept apart on purpose:

- A **notification** is a personal message to one member, about one record,
  when something happens to it that concerns them. It is theirs alone, it can
  be read and it is eventually deleted.
- The **activity timeline** is the organization's audit trail, read: who did
  what, and when. It is permanent and nobody can edit it.

Most events appear in the timeline and notify nobody. No event notifies
everybody.

| Page | Path |
| ---- | ---- |
| The signed-in member's notifications, and their preferences | `/[orgSlug]/notifications` |
| The activity timeline | `/[orgSlug]/activity` |

The bell in the header shows the member's unread count in the current
organization and links to their notifications. Activity is a tab in the
organization navigation. Services are in
[`src/server/notifications/`](src/server/notifications) and
[`src/server/activity/`](src/server/activity).

> **Delivery.** Notifications are shown inside NEXUS only. Nothing is sent by
> email, SMS or push, and nothing is real-time: the bell is counted when a
> page is rendered, and again on every navigation and after every action.
> There is no polling, no WebSocket and no background job.

### What notifies whom

| Event | Who is told | Category |
| ----- | ----------- | -------- |
| Added to a project | the member who was added | Projects and tasks |
| A project's status changes | the project's members | Projects and tasks |
| A task is assigned | the new assignee | Projects and tasks |
| A task's status is changed by someone else | its assignee | Projects and tasks |
| An expense is submitted | members who may review expenses | Expenses |
| An expense is approved, rejected or marked paid | the member who filed it | Expenses |
| A payment is recorded or reversed on an invoice | the member who created the invoice | Invoice payments |
| An invitation is accepted | the member who sent it | Your membership |
| A member's role changes, or ownership is transferred to them | that member | Your membership |

Rules that apply to every row, decided in one function
([`notify`](src/server/notifications/notify.ts)) from the database as it is
at that moment, not by the caller:

- **Never the person who did it.** The database refuses it as well.
- **Only active members** of the organization. A suspended or removed member,
  or an id from another organization, is told nothing.
- **Only if their role, now, may see the record.** A payment notice needs
  `finance:view`, a request to review needs `expenses:review`, news of an
  invitation needs `invitations:manage`. Someone who created an invoice and
  was later demoted gets no further financial notices.
- **Not if they switched the category off** (except "Your membership").
- At most 100 people per event.

Not implemented, deliberately: **"task overdue"** (nothing in NEXUS runs on a
schedule, so there is no moment at which a task becomes overdue to notify
about; overdue work is on the task pages and in analytics), and **"you were
invited"** (an invitee is not a member yet; they receive an email).

### How a notification behaves

- **Committed with the change.** A notification is written inside the same
  transaction as the change it reports, right after the audit entry. Both
  commit or neither does; there is no queue and no second step that could
  fail on its own. Because it runs inside a business transaction it is
  written not to fail for reasons of its own: long names are shortened to fit
  rather than rejected.
- **No duplicates.** There is at most one *unread* notification per recipient,
  kind and record, enforced by a partial unique index that the insert
  conflicts on. A repeated or retried event, or two concurrent requests,
  refresh that one notification with the latest text instead of adding more.
  A task moved four times shows one message saying where it is now. Once it
  has been read, the next event creates a new one.
- **Its own text.** Title and body are stored when it is created, so it reads
  the same later whatever the record is renamed to. Metadata is a closed
  shape per kind (ids needed for a link); a rejection's reason, a payment
  reference and an invitee's address are never copied into a notification.
- **Access is checked again when it is shown.** If the recipient can no
  longer open the record (removed from the project, demoted, the record
  gone), the stored text is not shown at all: a neutral sentence takes its
  place and there is no link. Access regained, it reads as before.
- **Read state.** Marking read, marking all read and opening (which marks
  read and goes to the record) act on the caller's own notifications only.
  Once read, a notification is fixed.
- **Retention.** Notifications and preferences are **deleted when a
  membership ends** (removal or leaving). A membership row is reused if the
  person is invited back, so they return to an empty inbox and default
  preferences, not to the messages of a membership that was over. A
  suspended member cannot reach the organization at all; if reactivated, they
  find their notifications as they left them, each still subject to the
  access check above. Otherwise notifications are kept; there is no
  expiry yet.

### Preferences

Each member chooses, **per organization**, whether to receive each of three
categories: projects and tasks, expenses, invoice payments. The default is
on. The choice is enforced when a notification is created, so switching a
category off stops new ones; nothing already delivered is removed and
nothing is delivered retroactively when it is switched back on. The fourth
category, "Your membership" (role changes, accepted invitations), cannot be
switched off: the form has no field for it and the database refuses a row
that disables it. There are no email or other delivery preferences because
there is no other delivery.

### Who may see what in the activity timeline

An entry is shown only to someone who could already see the record it is
about. The rule is part of the query, for the count as well as the page, so
nothing about a hidden entry leaks through a total, a page number, a filter
or a search.

| Entries about | Owner | Admin | Manager | Employee |
| --- | :-: | :-: | :-: | :-: |
| The organization, members, invitations, work profiles, departments | ✓ | ✓ | – | – |
| Projects and their tasks | all | all | projects they are on | projects they are on |
| Clients, invoices, payments, expense categories | ✓ | ✓ | ✓ | – |
| Expenses | all | all | all | their own |

- Owners and admins hold `activity:view_all`. For everyone else the timeline
  is explicitly their own view, and the page says so.
- Project and task entries follow the project list's visibility filter.
  Finance entries follow `finance:view`; expense entries follow
  `expenses:view_all`, otherwise the viewer's own.
- Administration entries are for owners and admins only: they are about
  people, including suspended and removed ones a manager cannot see. Being a
  department's manager does not show its entries.
- Seeing an entry grants nothing. A link to the record appears only where the
  viewer may open it, and the record's page decides again.

**Notifications** have a simpler rule: each member sees their own, and nobody
sees anyone else's, whatever their role. An owner cannot read or mark a
member's notifications. A notification id that belongs to someone else, or to
another organization, is "not found", exactly like one that does not exist.

### Reading the timeline

Filters: category, what the entry is about, who did it, a date range (whole
UTC days) and search. They live in the URL and are validated on the server;
values outside the closed lists are ignored. Lists are paginated, 25 entries
a page, newest first.

**Historical accuracy.** A sentence is built only from what the entry itself
recorded when the event happened: the action and its metadata (statuses,
roles, amounts, invoice numbers, names of changed fields). The audit trail
deliberately does not record project names, task titles, client names or
expense titles, so a sentence says "Created a task (high priority)", never
"Created 'Fix login'". Separately, and labelled "now called", the page shows
what the record is called today, as a link if the viewer may open it.
Renaming a project changes that label and nothing else. The few names the
trail does record (a department's, an expense category's, the
organization's) are quoted as they were then.

**People.** An actor, or a person an entry refers to, is named only if the
viewer may see them in the directory now: active members for everyone,
anyone for owners and admins. Otherwise the entry says "a former member". A
manager cannot filter by, or search for, someone they cannot see. Reading
history restores nothing about a removed person.

**Search** matches the kind of event ("approved", "invoice"), the names and
numbers the entry recorded (a department's name, an invoice number), and the
name of an actor the viewer may see. It does not search record names the
trail does not hold. `%` and `_` are literal characters.

**Immutable.** The timeline module only reads: it exports no function that
writes. The table rejects `UPDATE`, `DELETE` and `TRUNCATE` (see
[Database](#database)); this milestone did not touch those triggers.

### What the database guarantees

Independently of the application
([migration](prisma/migrations/20261201175834_notifications/migration.sql)):

- Notifications and preferences are tenant-owned tables like the others:
  composite foreign keys including the organization for recipient, actor and
  member, all `ON DELETE RESTRICT`; `organization_id` immutable. A
  notification cannot be addressed to a member of another organization.
- **Nobody is notified of their own action** (`CHECK`: actor ≠ recipient).
- **One unread notification per recipient, kind and record** (partial unique
  index). It is also the index behind the unread count.
- **A notification stays the notification it was** (`NX011`): its recipient,
  kind and record never change, and once read nothing about it changes; it
  cannot be marked unread or reworded. While unread its text may be
  refreshed, which is how a repeated event is folded into it.
- Titles are not blank and bounded, bodies bounded, and the record is one of
  the kinds the application notifies about; a read time is not before the
  creation time (both are stamped by the database clock).
- **"Your membership" cannot be switched off** (`CHECK`), and a member has at
  most one choice per category.
- Deleting a notification is allowed: notifications are personal, not an
  audit record. Deleting a member who has notifications is not.

### Known limitations

- In-app only: no email, SMS, push or real-time delivery, and the bell does
  not update until the next navigation or action.
- No "task overdue" notification, and none for being invited.
- A task's assignee is the only person told when its status changes; a
  project's lead is not told when work is completed.
- Coalescing means a busy record shows its latest state, not each step; the
  full history is in the activity timeline.
- Notifications are kept until the membership ends; there is no expiry, no
  "mark as unread" and no way to delete one.
- At most 100 people are notified per event; in a very large organization,
  an expense submission reaches the first 100 reviewers.
- The timeline cannot be searched by a project's or task's name, because the
  trail does not record them, and a sentence does not name them.
- For a member who is not an owner or admin, the timeline covers at most the
  5,000 most recent projects they are on.
- There is no export of the timeline.
- Times are shown in UTC.

## Settings and administration

Settings live in two places, because they belong to two different things.

**Your account** (`/account`) is about the person, and follows them into
every organization:

- **Profile.** The display name can be changed. It is trimmed, inner
  whitespace is collapsed, and it must be 1 to 100 characters on one line (no
  control characters). The same rule (`src/lib/display-name.ts`) is applied
  by the form and by the auth layer. The email address is shown with its
  verification state and cannot be changed.
- **Security.** A summary of what protects the account as it is (confirmed
  email, sign-in method, number of signed-in devices, and a plain statement
  that two-step verification is not available), and the password change,
  which needs the current password and signs out every other device.
- **Devices.** Every session, with sign-out for one or for all others.
- **Organizations.** Each organization the person belongs to, their role in
  it, and links to its settings and to their notification preferences there.
- **Preferences.** Theme is kept in the browser; notification preferences
  are per organization.

**An organization's administration** is three existing pages tied together by
one row of links (`SettingsNav`): *Organization* (`/{slug}/settings`: name,
brand colour, currency, time zone, its permanent address and member count,
leaving, transferring ownership, deleting), *Members and invitations*
(`/{slug}/members`) and *Departments*. The row also links to the viewer's own
notification preferences and account. It is navigation only: every page and
every service still decides for itself what a role may see and do, and a role
that may only read a page gets it read-only. The roles, the rules for
changing them and the ownership invariant are unchanged and are described
under [Roles](#roles).

Destructive operations ask twice: leaving and transferring ownership show a
confirmation step before anything is sent, removing a member confirms, and
deleting an organization requires typing its address. The confirmation is a
courtesy of the interface; the rules themselves are enforced by the services
and the database whatever a request looks like.

### The profile endpoint

Changing a name goes through Better Auth's `/update-user`, which by itself
would also accept a picture address and any additional user field. A request
hook narrows it: the body must be an object with exactly one field, `name`,
holding a valid name, or the request is refused with 400 and nothing is
changed. (Extra fields are refused, not dropped: a hook's replacement body
is merged with the original, so dropping them there is not possible.) The
endpoint acts on the session's own user only (there is no user id in the
request to aim at anyone else), requires a same-origin request, and is rate
limited to 10 changes per 10 minutes per client address. `/change-email` and
`/delete-user` are disabled and answer 404.

### Known limitations

These are deliberate, and nothing in the interface suggests otherwise:

- **No email change.** The address is the sign-in identity; changing it
  safely needs confirmation from both the old and the new address, and that
  flow is not built.
- **No profile pictures or organization logos.** There is no file storage,
  and accepting a remote image address would let one member make every
  colleague's browser request a URL of their choosing.
- **No two-step verification, single sign-on, passkeys or recovery codes.**
- **No account deletion.** A person can leave every organization, but the
  account remains.
- **An organization's address (slug) cannot be changed**, and there is no
  free-text description of an organization.
- A change of display name is not written to any organization's activity
  log: the name belongs to the person, not to an organization. It takes
  effect everywhere at once, including in existing activity entries, which
  name people by their current name.
- No per-account language, date-format or time-zone preference.

## Database

PostgreSQL 17 through Prisma 7. The schema is in
[`prisma/schema.prisma`](prisma/schema.prisma); its header documents the
conventions.

**Models (Phase 2).** Global: `User`, `Session`, `Account`, `Verification`,
`RateLimit` (the shape Better Auth's Prisma adapter expects) and
`Organization`. Tenant-owned: `OrganizationMember`, `Department`,
`Invitation`, `ActivityLog`, `Project`, `ProjectMember`, `Task`, `Client`,
`Invoice`, `InvoiceItem`, `Payment`, `ExpenseCategory`, `Expense`,
`Notification`, `NotificationPreference`.
`Department` gained a manager and an archive state, and the membership row
carries the work profile. There are seven migrations; each is additive.

**IDs** are UUIDv7 generated by Prisma Client and stored as native `uuid`.
PostgreSQL 17 has no `uuidv7()`, so there is no database default: write
through Prisma, or supply the id yourself in raw SQL.

**Tenant-owned tables** all follow four rules, which the tests enforce for
every table that has an `organization_id` column:

1. `organization_id` is `NOT NULL` and references `organizations` with
   `ON DELETE RESTRICT`.
2. `UNIQUE (organization_id, id)` exists.
3. References to other tenant-owned tables are composite
   (`organization_id` + id), so a row cannot point into another organization.
4. A trigger makes `organization_id` immutable.

**Hand-written SQL.** Prisma cannot express CHECK constraints, partial
indexes or triggers. They are written by hand at the end of the migration
that creates the table, under a `HAND-WRITTEN SECTION` banner:

| Kind | Objects |
| ---- | ------- |
| CHECK | department name and description bounded, archived department has no manager; job title bounded; organization slug format, brand colour, currency, next invoice number; invitation role is not `OWNER`, email is lowercase, send count ≥ 1; project name and task title not blank and bounded; project due date not before start; task `completed_at` set exactly when done; and the finance checks listed under [Finance](#what-the-database-guarantees-2): amounts, currency codes, invoice figures agreeing with each other, invoice and expense status agreeing with their other columns, reviewer is not submitter, a reversal recorded whole |
| Partial unique index | one `PENDING` invitation per email per organization; one unread notification per recipient, kind and record |
| Triggers | `activity_logs` is append-only (no UPDATE, DELETE, TRUNCATE); `organization_id` immutable on each tenant-owned table; an issued invoice and its lines cannot change; a payment cannot be edited, deleted or truncated, only reversed once; a submitted expense's contents cannot change; a notification's recipient, kind and record cannot change, and a read one cannot change at all |
| Deferred constraint triggers | every live organization has an active owner; every project's lead is an active member; every department's manager is an active member; nobody is assigned to an archived department; an invoice's subtotal equals the sum of its lines and its amount paid equals the sum of its payments that are not reversed. Checked at commit |
| Expression index | department names, and expense category names, unique per organization ignoring case |
| Deferred foreign key (hand-edited to be deferrable) | a project's lead is one of the project's members |
| Serializing triggers | removing, demoting or suspending an active owner first locks the organization row |

Prisma neither reports these as drift nor restores them if they are lost, so
they are listed in
[`tests/integration/support/schema-contract.ts`](tests/integration/support/schema-contract.ts)
and the schema-contract tests compare that list with the database catalog in
both directions. **When you add a table or a hand-written object, add it to
the contract too**; the tests fail until you do.

#### The ownership invariant

*Every organization that is not deleted has at least one `ACTIVE` `OWNER`*,
whoever writes to the database and however
([migration](prisma/migrations/20261130133051_organization_owner_invariant/migration.sql)).

- **Checked at commit.** Deferred constraint triggers on `organizations`
  (insert, restore) and `organization_members` (insert, role or status
  change, delete) raise `NX003` if the organization ends the transaction
  without an owner. Being deferred, they allow an organization and its first
  owner to be created together, and ownership to be transferred, in one
  transaction; a deleted organization is exempt, and cannot be restored
  without an owner.
- **Safe under concurrency.** A check that only counts owners at commit can
  be defeated by two transactions each removing a different owner: each
  counts the other's owner, which is still there in its snapshot. So a second,
  immediate trigger makes any change that takes an owner away first write to
  the organization row. Concurrent owner-removing transactions for one
  organization then run one after another (READ COMMITTED) or fail with a
  serialization error (REPEATABLE READ and above). The tests include the
  exact race, and show it succeeding when that trigger is disabled.

The triggers raise private SQLSTATE codes (`NX001` append-only, `NX002`
organization change, `NX003` organization without an owner, `NX004` project
lead not active, `NX005` department manager not active, `NX006` archived
department in use, `NX007` issued invoice changed, `NX008` payment changed,
`NX009` invoice disagrees with its lines or payments, `NX010` submitted
expense changed, `NX011` notification changed), declared in
[`src/server/db/sqlstate.ts`](src/server/db/sqlstate.ts). Read them from a
Prisma error with `getSqlState()` in
[`src/server/db/errors.ts`](src/server/db/errors.ts). Never send a database
error to a client: its detail can contain the whole failing row.

### Changing the schema

```bash
# 1. Edit prisma/schema.prisma, then create the migration without applying it.
#    Always pass --name: without it the command waits for input.
npm run db:migrate -- --create-only --name describe_the_change

# 2. Review the generated SQL. Append hand-written constraints or triggers,
#    and update tests/integration/support/schema-contract.ts.

# 3. Apply it and run the tests.
npm run db:deploy
npm run test:integration
```

Never edit a migration that has been committed; add a new one. Never create a
table outside `schema.prisma`: Prisma would drop it in the next migration.

## Project structure

```
prisma/                  Schema and migrations
prisma7.config.ts        Prisma CLI configuration (connection URL lives here)
src/
  app/                   Routes: pages, layouts, route handlers
    (auth)/              Sign-in, sign-up, verify-email, forgot/reset password
    account/             Signed-in account page (password, devices)
    organizations/       The user's organizations; create one
    [orgSlug]/           One organization: overview, projects, tasks, employees, departments, finance, analytics, activity, notifications, members, settings
    api/auth/            Better Auth HTTP endpoints
    api/health/          Liveness/readiness probe
    design-system/       Living style guide
  proxy.ts               Enforces each route's class before rendering (redirect, 404)
  components/
    ui/                  shadcn/ui primitives
    layout/  brand/  theme/
  config/                Static site configuration; routes.ts classifies every top-level route
  features/<feature>/    Feature modules: components, actions, queries, schemas
  server/                Server-only code
    auth/                Better Auth configuration, session helpers, dispatch
    tenant/              TenantContext: loading and requiring it; the proxy's gate
    rbac/                Role hierarchy, permissions, membership, project and finance rules
    organizations/       Organization, membership and invitation services (locked transactions)
    projects/            Project and task services
    departments/         Department services; what happens to them when membership changes
    employees/           The employee directory and work profiles
    finance/             Money arithmetic; client, invoice, payment and expense services; the overview
    analytics/           Period resolution, comparisons, CSV encoding; read-only aggregate queries and exports
    notifications/       What notifies whom; creating notifications inside business transactions; a member's own inbox and preferences
    activity/            Describing audit entries from their own metadata; the visibility-scoped timeline query
    security/            Rate limiter, trusted client address
    audit/               Append-only activity log writer
    errors.ts            Domain errors with a closed list of reasons
    email/               Mailer interface and SMTP transport
    db/                  Prisma client, database health, SQLSTATE helpers
  lib/                   Shared utilities, environment validation
  generated/prisma/      Generated Prisma client (git-ignored)
tests/
  integration/           Vitest specs that run against PostgreSQL
    support/             Test database setup, fixtures, schema contract
  e2e/                   Playwright specs
  stubs/                 Test doubles for Vitest
```

Unit tests sit next to the code they cover (`*.test.ts`).

## Architecture notes

### Multi-tenancy

Shared database, shared schema; every tenant-owned row carries
`organizationId`. Isolation is enforced in three independent layers:

1. **Tenant resolved on the server.** Routes live under `/[orgSlug]/…`. Each
   request resolves the session and the user's membership for that slug into
   a `TenantContext`. Organization IDs and roles sent by the client are never
   trusted.
2. **Tenant-scoped data access.** Feature code cannot import the Prisma
   client (an ESLint rule forbids it outside `src/server`). Repository
   functions require a `TenantContext` and always filter by organization.
3. **Database constraints.** Child tables reference parents with composite
   foreign keys that include `organizationId`, so PostgreSQL rejects
   cross-tenant references even if application code is wrong.

### Rendering

Cache Components is enabled. Anything that reads request data or the database
sits behind `<Suspense>` and streams; the rest is prerendered. For example the
home page shell is static while its database status row is rendered per
request. `GET` route handlers that must not be prerendered call
`connection()` first (see the health endpoint).

Because the static shell is sent first, the HTTP status of a page is fixed
before its request-time code runs. Anything that must produce a real 404 or
redirect status is decided in [`src/proxy.ts`](src/proxy.ts), before
rendering; see [Tenant context](#tenant-context).

### Theming

Components use semantic tokens only (`bg-card`, `text-muted-foreground`),
defined for light and dark in [`src/app/globals.css`](src/app/globals.css).
The preference is stored in `localStorage` and applied by a blocking inline
script before first paint, so there is no flash on load.

## Known issues

- **`effect` (open).** `npm audit` reports a high-severity ReDoS advisory in
  `effect`, reached through the Prisma **CLI**: `prisma` → `@prisma/config` →
  `effect`. npm lists it three times, once for each package in that chain; it
  is one advisory.
  - `@prisma/config` pins `effect` to an exact version (3.20.0), in Prisma
    7.10.1, the newest Prisma 7 release. A patched `effect` exists, but no
    Prisma 7 release uses it.
  - The CLI is a peer of `@prisma/client`, so it is installed even with
    `--omit=dev`, and it runs outside development: `prisma generate` at
    `postinstall`, and `prisma migrate deploy` when deploying. It is not
    imported by the application and does not run while serving requests.
  - Exposure as far as we can tell: the vulnerable function
    (`Schema.TemplateLiteral`) is not called by the installed
    `@prisma/config`, and the CLI's only input is this repository's own
    configuration. That is an assessment, not a fix.
  - Deliberately not done: forcing a newer `effect` with an npm `overrides`
    entry (it contradicts Prisma's exact pin and yields a combination Prisma
    has not released), and downgrading to Prisma 6, which is what
    `npm audit fix --force` proposes. Revisit when Prisma ships a compatible
    release with a patched `effect`.

- **`cross-spawn` (fixed in the lockfile).** `npm audit` reported a critical
  advisory in `cross-spawn` 7.0.x: command injection on Windows when a batch
  file is spawned with attacker-influenced arguments. It was updated to
  7.1.2 with `npm audit fix`, within the ranges its dependents already
  declare; no other package changed. It is not a dependency of one tool
  only. It is reached four ways:
  - `eslint` → `cross-spawn`
  - `prisma` → `@prisma/dev` → `foreground-child` → `cross-spawn`
  - `shadcn` → `execa` → `cross-spawn`
  - `shadcn` → `@dotenvx/dotenvx` → `execa` → `cross-spawn`

  All four are development and build tooling (linting, the Prisma CLI, and
  the shadcn CLI, whose package also supplies a stylesheet at build time);
  none is request-handling code. That does not make such a dependency
  harmless: these tools run on developers' machines, which here include
  Windows, and on any host that installs or builds the project, with the
  access those have. Keep them patched like anything else.

  Next.js additionally ships its own bundled copy of `cross-spawn` inside
  the `next` package, used by some of its command-line helpers. It carries
  no version number, is invisible to `npm audit`, and cannot be updated
  separately from Next.js, so its status is unknown here; it changes only
  by upgrading Next.js.

- Integration tests print a `pg` deprecation warning ("Calling client.query()
  when the client is already executing a query"). It is raised inside
  `@prisma/adapter-pg`'s transaction code, not by NEXUS, and is harmless on
  `pg` 8. Do not upgrade `pg` to 9 until Prisma's adapter supports it.

## Roadmap

- [x] **Phase 1 — Foundation:** tooling, design system, database connectivity
- [ ] **Phase 2 — Authentication and tenancy:** schema, auth, organizations, RBAC
  - [x] Milestone 1: database schema and migration
  - [x] Milestone 2: authentication (Better Auth)
  - [x] Milestone 3: tenant context, organization management, membership and RBAC
  - [x] Milestone 4: invitations; database-level ownership invariant; creation limits; real HTTP 404
  - [ ] Milestone 5: hardening and documentation
- [ ] **Phase 3 — Core features:** dashboard, employees, projects, tasks
  - [x] Projects and tasks
  - [x] Employees and departments
- [ ] **Phase 4 — Finance:** invoices, expenses, financial analytics
  - [x] Clients, invoices, manual payments, expenses with approval, financial overview
  - [x] Analytics: KPIs with period comparisons, charts, drill-down, CSV exports
- [ ] **Phase 5 — Advanced:** notifications, activity log, reporting, search, settings
  - [x] In-app notifications with preferences; activity timeline
  - [x] Account settings and organization administration
- [ ] **Phase 6 — Quality and deployment:** test coverage, security review, production Docker image, CI/CD
