# Known limitations

Everything NEXUS 1.0.0 is known not to do, or to do in a limited way, in one
place. Each item is deliberate or accepted; none is a defect waiting to
surprise you. The security items are discussed, with their reasons, in the
[security review](security-review.md).
## Authentication

- Session tokens are stored unhashed in the `sessions` table (Better Auth
  has no option for this). Database read access allows session hijacking.
- Email-verification links are signed tokens, not database rows: they cannot
  be revoked during their 1-hour life, and rotating `AUTH_SECRET` invalidates
  outstanding ones.
- Rate limits are per client address only, sign-in included: there is no
  per-account lockout, so a password can be guessed slowly from many
  addresses. There is no CAPTCHA, multi-factor authentication, SSO or
  breached-password check.
- Sessions last seven days and are renewed by use.
- `GET /api/auth/list-sessions` returns the signed-in user's own sessions
  with their tokens (Better Auth's behaviour; the device list is built on
  it). Script running in a signed-in page could therefore read the tokens of
  that user's other devices, which the `HttpOnly` cookie otherwise hides.
- A display name or organization name is plain text chosen by its owner and
  appears in emails to other people (invitations, for example). It cannot
  contain markup, line breaks or direction overrides, but it can contain
  words and addresses of the owner's choosing.
- The confirmation button stops scanners that fetch links or run page
  scripts. A scanner that renders the page and clicks buttons could still
  confirm an address; no link-based flow can rule that out.
- A device whose session is revoked elsewhere keeps showing the page it had
  already loaded until its next request, which is refused.
- Without `AUTH_PROXY_SECRET`, the app cannot tell a request that came
  through the proxy from one that reached its port directly.

## Organizations and access control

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
- Task descriptions are plain text. There are no comments, attachments or
  subtasks.

## Employees and departments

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

## Security headers

- The Content-Security-Policy allows inline scripts and inline styles
  (`'unsafe-inline'` in `script-src` and `style-src`). It still blocks
  scripts, styles, frames, fonts and connections from any other origin,
  plugins, `eval`, and being framed; what it cannot do is stop an injected
  inline script from running. The reasons, and what would have to change to
  remove them, are in the
  [security review](security-review.md#the-content-security-policy).
- `Strict-Transport-Security` is sent without `preload`. Submitting a domain
  to the preload list is the operator's decision.

## Deployment and operations

- One application container on one host. There is no horizontal scaling
  guidance, no zero-downtime upgrade, and no high-availability database;
  an upgrade has a short interruption.
- No down-migrations. Rolling back past a migration means restoring the
  backup taken before the upgrade.
- Backups are a documented manual command (`pg_dump`), not a scheduled job.
- Logs go to the container's output only. There is no log shipping, no
  metrics endpoint, no tracing and no error-reporting service.
- `/api/health` is public and not rate limited. It runs one trivial query.
- Configuration validation does not check that `AUTH_SECRET` is random, that
  the database connection uses TLS, or that the SMTP server does. With
  `SMTP_SECURE` unset, the connection upgrades to TLS when the server
  offers it and is not refused when it does not.
- A failed email is logged with the SMTP error, which can include the
  recipient's address.
- The activity timeline shows an exact total and pages by offset. Both grow
  with the number of entries: for an organization with about 200,000
  entries, a member's filtered first page took about 0.3 seconds, most of
  it PostgreSQL's JIT compiler (`jit = off` removes that part).
- The member list (`/{slug}/members`) is read whole, not paginated.
- The error pages are not covered by an automated rendering test: nothing
  in the product can be made to fail on request without adding a hook that
  would exist only for the test. The logic they share is unit-tested. The
  application-level and organization-level pages were checked by hand in a
  production build (a page was made to throw an error carrying a marker
  string; the browser received the reference and never the marker). The
  last-resort page for a failure of the root layout itself
  (`global-error.tsx`) was not exercised.
- When a page fails to render, the framework's own log entry includes the
  error's message, which for a database error can quote values from the
  failing statement. Treat the logs as sensitive.
- The end-to-end suite needs Docker services and about ten minutes.
- The demo seed cannot be undone in place: an organization cannot be
  hard-deleted, so removing the demo means recreating the database.
- No LICENSE file is included; no licence is granted by this repository.

## Dependencies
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
