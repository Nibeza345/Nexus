# Development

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

## Demo data

```bash
npm run db:seed
```

creates one organization, **Northwind Studio** (`/nexus-demo`), with seven
people in all four roles, three departments, three projects with sixteen
tasks, three clients, five invoices in different states with payments, six
expenses at each stage of approval, and the notifications and activity
entries those produce.

| Role     | Sign in as                    |
| -------- | ----------------------------- |
| Owner    | `owner@nexus-demo.example`    |
| Admin    | `admin@nexus-demo.example`    |
| Manager  | `manager@nexus-demo.example`, `priya@nexus-demo.example` |
| Employee | `employee@nexus-demo.example`, `lina@nexus-demo.example`, `tomas@nexus-demo.example` |

The password for all of them is `nexus-demo-password`.

**This is for development only.** The password is public, in this file and in
the source. The seed refuses to run when `NODE_ENV` is `production`, and it
must never be run against a database that holds real data.

How it behaves ([`prisma/seed.ts`](../prisma/seed.ts)):

- Apart from the user accounts and their memberships, everything is created
  by calling the application's own services as the demo people. Every
  permission rule, database constraint, audit entry and notification is
  what the product itself would produce; nothing is written around a rule.
- It is safe to run twice. Once the demo is complete, another run changes
  nothing and says so. A run that was interrupted is finished by the next
  one: each step looks for what it would create before creating it.
- Every address is on `nexus-demo.example`. The `.example` top-level domain
  is reserved and cannot receive mail. The people and companies are invented.
- Dates are relative to the day it runs, so the demo always has something
  overdue and something due soon.
- An organization cannot be hard-deleted (the audit trail is append-only),
  so the demo stays in that database. Use a fresh database to start over.

## Screenshots

The pictures in [`docs/screenshots`](screenshots) are captured from the demo
organization by [`scripts/screenshots.mjs`](../scripts/screenshots.mjs):

```bash
npm run db:seed
npm run build && npm run start     # in one terminal (or: npm run dev)
npm run screenshots                # in another
```

`npm run start` applies the production configuration rules, so it needs a
real `AUTH_SECRET` and the SMTP variables set in its environment; `npm run
dev` does not. `SCREENSHOT_BASE_URL` points the script at another address.

## Scripts

| Command                    | Purpose                                              |
| -------------------------- | ---------------------------------------------------- |
| `npm run dev`              | Development server                                   |
| `npm run build`            | Production build                                     |
| `npm run start`            | Serve the production build                           |
| `npm run lint`             | ESLint                                               |
| `npm run typecheck`        | Generate route types, then `tsc --noEmit`            |
| `npm run test`             | Unit tests (Vitest, no database)                     |
| `npm run test:integration` | Integration tests against a real PostgreSQL database |
| `npm run test:e2e`         | End-to-end tests against a production build          |
| `npm run check`            | Lint + typecheck + unit tests                        |
| `npm run services:up`      | Start PostgreSQL and Mailpit                         |
| `npm run services:down`    | Stop them (data is kept in a Docker volume)          |
| `npm run db:up`            | Start PostgreSQL only                                |
| `npm run db:down`          | Stop all containers                                  |
| `npm run db:validate`      | Validate `schema.prisma`                             |
| `npm run db:migrate`       | Create a migration in development (see [Database](database.md#changing-the-schema)) |
| `npm run db:deploy`        | Apply pending migrations (local, CI, production)     |
| `npm run db:status`        | Show applied and pending migrations                  |
| `npm run db:seed`          | Create the demo organization (development only)      |
| `npm run db:studio`        | Prisma Studio                                        |
| `npm run screenshots`      | Capture `docs/screenshots` from the running demo     |

## Testing

| Suite       | Location                 | Needs               | What it covers |
| ----------- | ------------------------ | ------------------- | -------------- |
| Unit        | `src/**/*.test.ts`       | nothing             | Pure logic |
| Integration | `tests/integration/`     | `npm run db:up`     | The schema, constraints and triggers, and every service (organizations, members, invitations, limits, projects, departments, finance, analytics, notifications, settings) with its concurrency and cross-tenant cases, on a real database |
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

Every end-to-end test also watches the browser console of every page it
opens and fails if the browser reports a Content-Security-Policy violation
([`tests/e2e/support/fixtures.ts`](../tests/e2e/support/fixtures.ts)).

## Continuous integration

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every push
and pull request to `main`:

- **Lint, types, tests, build:** schema validation, ESLint, the typecheck,
  the unit tests, the integration tests against a PostgreSQL 17 service
  container, and a production build.
- **End-to-end tests:** the whole Playwright suite, with PostgreSQL and
  Mailpit as service containers and two workers, as it is run locally.

The workflow reads no repository secret. The database password and
`AUTH_SECRET` it uses are throwaway values written in the workflow file and
used only inside its own containers.

## Environment variables

They are listed, with what production requires of each, in
[Deployment: Configuration](deployment.md#configuration). In development the
defaults in `.env.example` work as they are.
