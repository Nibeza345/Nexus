# Architecture

## Stack

| Area       | Choice                                                    |
| ---------- | --------------------------------------------------------- |
| Framework  | Next.js 16 (App Router, Cache Components), React 19       |
| Language   | TypeScript 6, strict + `noUncheckedIndexedAccess`         |
| UI         | Tailwind CSS 4, shadcn/ui (Base UI), Lucide, Recharts 3   |
| Database   | PostgreSQL 17, Prisma 7 with the `pg` driver adapter      |
| Auth       | Better Auth 1.7 (identity only), Argon2id, Nodemailer     |
| Validation | Zod 4                                                     |
| Testing    | Vitest 5 (unit, integration), Playwright (end-to-end)     |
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

## Project structure

```
Dockerfile               Production image: the application, and a one-shot migrator
docker-compose.yml       Development services (PostgreSQL, Mailpit)
docker-compose.prod.yml  Single-host production stack
.github/workflows/ci.yml Continuous integration
docs/                    This documentation and the screenshots
scripts/screenshots.mjs  Captures docs/screenshots from the demo organization
prisma/                  Schema and migrations; seed.ts is the demo data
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
  lib/                   Shared utilities: environment validation, response headers, name rules, error reporting
  generated/prisma/      Generated Prisma client (git-ignored)
tests/
  integration/           Vitest specs that run against PostgreSQL
    support/             Test database setup, fixtures, schema contract
  e2e/                   Playwright specs
  stubs/                 Test doubles for Vitest
```

Unit tests sit next to the code they cover (`*.test.ts`).

## Multi-tenancy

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

## Rendering

Cache Components is enabled. Anything that reads request data or the database
sits behind `<Suspense>` and streams; the rest is prerendered. For example the
home page shell is static while its database status row is rendered per
request. `GET` route handlers that must not be prerendered call
`connection()` first (see the health endpoint).

Because the static shell is sent first, the HTTP status of a page is fixed
before its request-time code runs. Anything that must produce a real 404 or
redirect status is decided in [`src/proxy.ts`](../src/proxy.ts), before
rendering; see [Tenant context](organizations-and-access-control.md#tenant-context).

## Theming

Components use semantic tokens only (`bg-card`, `text-muted-foreground`),
defined for light and dark in [`src/app/globals.css`](../src/app/globals.css).
The preference is stored in `localStorage` and applied by a blocking inline
script before first paint, so there is no flash on load.

## Response headers

Every response carries the headers built in
[`src/lib/security-headers.ts`](../src/lib/security-headers.ts) and attached
in [`next.config.ts`](../next.config.ts): a Content-Security-Policy, a
Permissions-Policy that turns off every device feature, `X-Content-Type-Options`,
`X-Frame-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, and, in
production only, `Strict-Transport-Security`. The policy and the reason for
each of its two `'unsafe-inline'` entries are in the
[security review](security-review.md#the-content-security-policy).

## Errors

- **Expected failures** are `DomainError`s with a reason from a closed list
  ([`src/server/errors.ts`](../src/server/errors.ts)). Actions turn a reason
  into a fixed sentence; nothing from the database or from an exception's
  message reaches a client.
- **Unexpected failures** are logged once, on the server, by
  [`logServerError`](../src/lib/error-report.ts): one line with a scope, the
  operation, and the error's class, code, model and the first stack frames.
  The error's message is deliberately left out, because database messages
  can quote the values of a query. See [Operations](operations.md#logs).
- **Error pages.** [`src/app/error.tsx`](../src/app/error.tsx),
  [`src/app/[orgSlug]/error.tsx`](../src/app/%5BorgSlug%5D/error.tsx) and
  [`src/app/global-error.tsx`](../src/app/global-error.tsx) render one shared
  panel that says something went wrong, offers "Try again", and shows only
  the opaque reference Next.js assigns to the error, which matches a line in
  the server log.