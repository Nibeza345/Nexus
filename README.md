# NEXUS — Business Operations Platform

A multi-tenant platform for running an organization: people, projects,
tasks, clients, invoices, expenses and analytics, with role-based access
control and strict isolation between organizations.

**Version 1.0.0.** Everything described here is built and tested. NEXUS does
not connect to banks or payment gateways and is not accounting software; see
[Known limitations](#known-limitations).

![The organization overview](docs/screenshots/dashboard.png)

## Contents

- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [Stack](#stack)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Tests](#tests)
- [Deployment](#deployment)
- [Security](#security)
- [Known limitations](#known-limitations)
- [Documentation](#documentation)

## What it does

**Accounts and sign-in.** Email and password, with a confirmed address
before any session exists. Password reset, a list of signed-in devices with
sign-out for each, and a recent sign-in required for the operations that
cannot be undone.
[More](docs/authentication.md)

**Organizations and roles.** A person can belong to several organizations,
each at its own address (`/acme`). Four roles (owner, admin, manager,
employee) with rules about who may change whom, email invitations, ownership
transfer, and a database-level guarantee that an organization always has an
active owner.
[More](docs/organizations-and-access-control.md)

**Projects and tasks.** Projects with a lead and members; tasks with status,
priority, due date and assignee; a "My tasks" view across projects. Members
see the projects they are on; managers and above see all.
[More](docs/projects.md)

**Employees and departments.** A directory with search, filters and sorting,
work profiles (job title, department), and departments with a manager and an
archive state.
[More](docs/employees.md)

**Finance.** Clients; invoices with line items, a discount and a tax rate,
numbered when issued and immutable afterwards; payments recorded by hand and
reversible; expenses with a submit, approve, pay workflow in which nobody
approves their own; an overview per currency. Amounts are exact integers of
minor units, never floating point.
[More](docs/finance.md)

**Analytics.** Figures with comparisons against the previous period, charts,
drill-down into the records behind a number, and CSV exports, each computed
from what the viewer is allowed to see.
[More](docs/analytics.md)

**Notifications and activity.** An in-app inbox with per-type preferences,
and a timeline of everything that happened in the organization, filtered to
what the viewer may know about. The underlying audit log is append-only,
enforced by the database.
[More](docs/notifications.md)

**Settings.** Account profile and security, and organization
administration: name, brand colour, currency, time zone, leaving,
transferring and deleting.
[More](docs/settings.md)

## Screenshots

All taken from the demo organization created by `npm run db:seed`. Every
name, company and address in them is invented.

| | |
| --- | --- |
| ![Projects](docs/screenshots/projects.png) Projects | ![Financial overview](docs/screenshots/finance-overview.png) Financial overview |
| ![Invoices](docs/screenshots/invoices.png) Invoices | ![Analytics, dark theme](docs/screenshots/analytics.png) Analytics (dark theme) |
| ![Notifications](docs/screenshots/notifications.png) Notifications | ![Organization settings](docs/screenshots/settings.png) Organization settings |

<img src="docs/screenshots/projects-phone.png" alt="Projects at phone width, dark theme" width="260">

Projects at phone width (dark theme).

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

The reasons behind the pinned versions are in
[Architecture](docs/architecture.md#version-decisions-worth-knowing).

## Architecture

One Next.js application and one PostgreSQL database.

**Multi-tenancy** is a shared database and shared schema: every row an
organization owns carries its `organizationId`. Isolation is enforced in
three independent layers:

1. **The tenant is resolved on the server.** Routes live under
   `/[orgSlug]/…`. Each request resolves the session and that user's
   membership for the slug into a `TenantContext`. An organization id or a
   role sent by a client is never trusted.
2. **Data access is tenant-scoped.** Feature code cannot import the database
   client (an ESLint rule forbids it outside `src/server`). Services require
   a `TenantContext` and always filter by organization.
3. **The database refuses.** Child tables reference their parents with
   composite foreign keys that include `organizationId`, so PostgreSQL
   rejects a cross-organization reference even if application code is wrong.

**Rules live in the database where it matters.** Triggers and constraints,
written by hand in the migrations and pinned by a schema contract test,
guarantee that an organization always has an active owner, that the audit
log cannot be edited, that an issued invoice and a recorded payment cannot
be changed, and that money columns agree with each other.

**Writes are serialized per organization** with a row lock, inside one
transaction with their audit entry and notifications. A change, its record
and its consequences commit together or not at all.

**Rendering** uses Cache Components: static shells are prerendered and
request-specific parts stream in. Decisions that need a real HTTP status
(404 for an organization you are not in, redirects) are made in
`src/proxy.ts` before rendering.

More: [Architecture](docs/architecture.md), [Database](docs/database.md).

## Quick start

Prerequisites: Node.js 24 (`nvm use` reads `.nvmrc`) and Docker.

```bash
cp .env.example .env     # development defaults work as-is
npm install              # also generates the Prisma client
npm run services:up      # PostgreSQL and Mailpit, in Docker
npm run db:deploy        # applies the migrations
npm run db:seed          # optional: the demo organization
npm run dev              # http://localhost:3000
```

Sign up at <http://localhost:3000/sign-up>; the confirmation email arrives
in Mailpit at <http://localhost:8026>. Nothing is sent to real addresses in
development.

Or, after `npm run db:seed`, sign in to the demo organization:

| Role     | Email                         | Password              |
| -------- | ----------------------------- | --------------------- |
| Owner    | `owner@nexus-demo.example`    | `nexus-demo-password` |
| Admin    | `admin@nexus-demo.example`    | `nexus-demo-password` |
| Manager  | `manager@nexus-demo.example`  | `nexus-demo-password` |
| Employee | `employee@nexus-demo.example` | `nexus-demo-password` |

**The demo is for development only.** Its password is public. The seed
refuses to run when `NODE_ENV` is `production`; never run it against a
database with real data. Details: [Development](docs/development.md#demo-data).

## Tests

```bash
npm run lint
npm run typecheck
npm test                   # unit: pure logic, no database
npm run test:integration   # services and schema, on a real PostgreSQL
npm run test:e2e           # a production build, in a browser
```

| Suite       | What it covers |
| ----------- | -------------- |
| Unit        | Rules that need no database: roles and permissions, money arithmetic, date ranges, validation, response headers |
| Integration | Every service against PostgreSQL, with its cross-organization and concurrency cases, and the schema's constraints and triggers. Runs on its own database (`nexus_test`), rebuilt from the migrations every run |
| End-to-end  | The product in a browser against a production build, with real emails read from Mailpit, on its own database (`nexus_e2e`). Every test fails if the browser reports a Content-Security-Policy violation |

No suite touches the development database. The same checks run in GitHub
Actions on every push and pull request
([workflow](.github/workflows/ci.yml)).
More: [Development](docs/development.md#testing).

## Deployment

The repository ships a production image and a single-host Compose file:
PostgreSQL, a one-shot step that applies migrations, and the application,
which starts only if the migrations succeeded.

```bash
export POSTGRES_PASSWORD=... AUTH_SECRET=... APP_URL=https://nexus.example.com
export SMTP_HOST=... SMTP_PORT=587 EMAIL_FROM="NEXUS <no-reply@example.com>"
docker compose -f docker-compose.prod.yml up -d --build
```

- **HTTPS is required.** The application does not terminate TLS; put a
  reverse proxy in front of it. It refuses to start in production with a
  non-https `APP_URL`.
- Every secret comes from the environment. None has a default, and none is
  written into an image.
- The image runs as an unprivileged user on a read-only filesystem, and has
  a health check on `/api/health`.
- The production stack has its own Compose project and volume and cannot
  touch the development database.

Full guide: [Deployment](docs/deployment.md). Health, logs, backup and
restore, upgrade and rollback: [Operations](docs/operations.md).

## Security

- **Isolation** between organizations in three layers, as above; forged
  identifiers from another organization behave exactly like ones that do
  not exist.
- **Permissions are enforced on the server**, in services, whatever the
  interface shows. Roles and organization ids from a client are ignored.
- **Passwords** hashed with Argon2id; no session before the email is
  confirmed; sign-in does not reveal whether an address is registered.
- **Sessions** in the database, revocable immediately, `HttpOnly` cookies,
  origin checks on every state-changing request, rate limits per client
  address counted in PostgreSQL.
- **Response headers:** a Content-Security-Policy that confines everything
  to the application's own origin, HSTS, a Permissions-Policy that turns
  every device feature off, and no framing.
- **Errors** reach a client as one of a closed list of sentences. Database
  errors, stack traces, hashes and tokens do not.
- **An append-only audit log**, protected by database triggers.

The release was reviewed end to end; the findings, what was fixed, what was
accepted and why, and the policy in full are in the
[security review](docs/security-review.md).

## Known limitations

The most important ones. The complete list, by area, is in
[docs/known-limitations.md](docs/known-limitations.md).

- **No bank, card or payment-gateway integration**, and no money movement.
  Payments are records entered by hand. NEXUS is not accounting software and
  makes no claim of tax or regulatory compliance.
- **No currency conversion.** Each currency is totalled separately.
- **Email and password only.** No two-step verification, single sign-on or
  passkeys; no email change; no account deletion.
- **Rate limits are per client address**, with no per-account lockout.
- **Session tokens are stored unhashed** (a constraint of the auth library):
  read access to the database or a backup allows session hijacking.
- **The Content-Security-Policy allows inline scripts and styles**, which
  the rendering model requires; it still blocks everything from other
  origins.
- **Notifications are in-app only**, and the bell updates on the next
  navigation, not in real time.
- **No file storage:** no receipt attachments, profile pictures or logos.
- **Dates are UTC days**; "today" and "overdue" do not follow the
  organization's time zone.
- **One container on one host.** No high availability, no zero-downtime
  upgrade, no down-migrations, and backups are a manual command.
- **One open dependency advisory** (`effect`, reached only through the
  Prisma command-line tool), which cannot be fixed without leaving the
  supported Prisma release. It is assessed in the security review.
- **No LICENSE file.** No licence is granted by this repository.

## Documentation

| Document | Contents |
| -------- | -------- |
| [Architecture](docs/architecture.md) | Stack and version decisions, project structure, multi-tenancy, rendering, response headers, error handling |
| [Development](docs/development.md) | Setup, demo data, scripts, the three test suites, CI |
| [Authentication](docs/authentication.md) | Sign-up, sessions, rate limits, client addresses behind a reverse proxy |
| [Organizations and access control](docs/organizations-and-access-control.md) | Tenant context, roles, how a change is authorized, invitations |
| [Projects and tasks](docs/projects.md) | Permissions, lifecycle, what the database guarantees |
| [Employees and departments](docs/employees.md) | The directory, work profiles, departments |
| [Finance](docs/finance.md) | Money, clients, invoices, payments, expenses, the overview |
| [Analytics](docs/analytics.md) | Who sees what, periods, definitions, exports |
| [Notifications and activity](docs/notifications.md) | What notifies whom, preferences, the timeline |
| [Settings and administration](docs/settings.md) | Account and organization settings, name rules |
| [Database](docs/database.md) | Models, invariants, migrations, the performance review |
| [Deployment](docs/deployment.md) | The image, configuration, first deployment, the reverse proxy |
| [Operations](docs/operations.md) | Health, logs, backup and restore, upgrade and rollback |
| [Security review](docs/security-review.md) | Findings, fixes, accepted risks, the Content-Security-Policy |
| [Known limitations](docs/known-limitations.md) | Everything NEXUS does not do, in one list |
