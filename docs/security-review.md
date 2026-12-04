# Security review (1.0.0)

A review of the finished product before its first release: what was looked
at, what was found, what was fixed, and what was accepted and why.

It is a review by the project's own engineer of its own code, helped by
tests. It is not an independent audit or a penetration test, and it does not
replace one.

## Scope and method

Read in full, as an attacker would use them:

- **Authentication and sessions:** the Better Auth configuration and its
  request hooks, every auth Server Action, the `/api/auth/*` handler, which
  endpoints are reachable and which are disabled, cookies, session lifetime
  and revocation, password hashing, reset and verification tokens.
- **CSRF and origin checks**, and **rate limits**, per endpoint.
- **Every Server Action and every route handler** in the application: for
  each, where the organization comes from, where the role comes from, what
  is validated, and what an identifier belonging to another organization
  does when it is supplied by hand.
- **Input validation** at the service boundary, not only in forms.
- **CSV export:** formula injection, CSV syntax, bounds, what columns leave.
- **Error handling:** what reaches a client and what reaches the log.
- **Secrets and configuration:** what is in the repository, what is baked
  into an image, and what production validation enforces.
- **Response headers** and **dependencies**.

Each defect was fixed with a regression test, and the new security logic was
mutation-checked: the code was deliberately broken in 34 ways, one at a
time, and the tests had to fail each time. All 34 were caught.

## What held

No change was needed in these areas.

- **Tenant isolation.** No action or handler takes an organization id or a
  role from the client. The organization is resolved from the URL slug and
  the session's membership on every request; every service filters by it;
  composite foreign keys reject a cross-organization reference in the
  database even if the code were wrong. Forged identifiers from another
  organization answer exactly as identifiers that do not exist.
- **SQL injection.** Queries go through Prisma. The few hand-written
  statements (analytics time series, the activity timeline) take every
  value as a bound parameter; search terms have `%` and `_` escaped.
- **Open redirects.** Post-sign-in destinations are checked against the
  application's own paths.
- **Error leakage.** Failures are mapped to a closed list of sentences. No
  database message, Prisma detail, stack, password hash, token or session
  id reaches a client. (Verified again for rendering failures: see
  [Known limitations](known-limitations.md#deployment-and-operations).)
- **CSV export.** Cells that a spreadsheet would read as a formula are
  neutralised; quoting follows RFC 4180; exports are bounded and
  permission-checked like the pages they mirror.
- **Passwords and tokens.** Argon2id; reset tokens stored as digests, single
  use, one hour; a reset revokes every session.
- **Secrets.** None in the repository (Gitleaks over the whole history
  reports only three known test fixtures), none in the image, and none with
  a production default.

## Findings

| # | Finding | Severity | Status |
| - | ------- | -------- | ------ |
| 1 | Promoting a member to owner did not require a recent sign-in | Medium | Fixed |
| 2 | No Content-Security-Policy, HSTS or Permissions-Policy | Medium | Fixed |
| 3 | Display names could carry direction overrides or be invisible | Low | Fixed |
| 4 | Direct HTTP sign-up skipped the name rule and accepted a picture address | Low | Fixed |
| 5 | Organization names were not held to one plain line by the services | Low | Fixed |
| 6 | Unexpected errors were logged too thinly in most places and too fully in one | Low | Fixed |
| 7 | Script and style policies need `'unsafe-inline'` | Low | Accepted |
| 8 | Sign-in is rate limited per client address, not per account | Low | Accepted (earlier decision) |
| 9 | Sessions last seven days | Low | Accepted (earlier decision) |
| 10 | Session tokens are stored and listed in plain form | Medium | Accepted (earlier decision) |
| 11 | SMTP transport security is not enforced | Low | Accepted |
| 12 | Names chosen by users appear in emails to other people | Low | Accepted |
| 13 | A signed-in user can learn whether an organization address is taken | Info | Accepted |
| 14 | `/api/health` is public and not rate limited | Info | Accepted |
| 15 | Production validation cannot judge secret quality or transport security | Info | Accepted |
| 16 | `effect` advisory GHSA-7589-6fvf-x4pw in the Prisma CLI | High (advisory), low exposure | Accepted |
| 17 | Isolation is enforced by the application and foreign keys, not row-level security | Info | Accepted (earlier decision) |

### 1. Promotion to owner without a recent sign-in (fixed)

**Where:** `changeMemberRoleAction` in
[`src/features/organizations/actions.ts`](../src/features/organizations/actions.ts).

Transferring ownership and deleting an organization have always required a
sign-in within the last ten minutes, so that an unattended, long-signed-in
browser cannot give an organization away. But an owner could also make
another member an owner through the ordinary role control, which had no such
check, and the result is the same: someone else now holds full control and
can remove the original owner.

**Fix:** setting a role to `OWNER` now requires the same recent sign-in.
Other role changes are unchanged. This applies an existing rule to a path
that had escaped it; the roles, the permissions and the ownership invariant
are as they were.

**Test:** `tests/e2e/settings.spec.ts`, "ownership needs a recent sign-in,
by every route": with a session aged past the limit, promotion to owner,
transfer and deletion are all refused, an ordinary role change still works,
and all three work after signing in again.

### 2. No Content-Security-Policy, HSTS or Permissions-Policy (fixed)

**Where:** [`next.config.ts`](../next.config.ts), which set framing,
sniffing and referrer headers only.

**Fix:** [`src/lib/security-headers.ts`](../src/lib/security-headers.ts)
builds the full set and `next.config.ts` attaches it to every route. See
[The Content-Security-Policy](#the-content-security-policy) below.

**Tests:** unit tests on the policy; an end-to-end test that reads the
headers from real responses (pages, the auth API, the health endpoint, a
404); and every end-to-end test now fails if the browser reports a policy
violation on any page it opens. The full suite runs clean under the policy.

### 3. Display names with direction overrides, or with nothing visible (fixed)

**Where:** [`src/lib/display-name.ts`](../src/lib/display-name.ts).

A name was any 1 to 100 characters on one line. That allowed a name made
only of invisible characters, and names containing bidirectional controls,
which reorder how surrounding text is displayed. In a member list, an
activity entry or an email, such a name can make a line read as something
it does not say.

**Fix:** a name must contain at least one letter or number, and may not
contain U+061C, U+200E, U+200F, U+202A to U+202E or U+2066 to U+2069.
U+200C and U+200D (zero-width non-joiner and joiner) stay allowed, because
Persian, several Indic scripts and many emoji need them. The Hangul filler
characters, which Unicode classes as letters but which render as nothing,
do not count as the required letter.

**Tests:** unit tests for the rule; integration tests that a zero-width-only
name and a direction override are refused with 400 and leave the stored
name unchanged.

### 4. Direct HTTP sign-up skipped the name rule (fixed)

**Where:** the request hooks in
[`src/server/auth/options.ts`](../src/server/auth/options.ts).

The sign-up form validated the name, but `POST /api/auth/sign-up/email` is
reachable without the form and applied only Better Auth's own checks. It
also accepted an `image` field: an address every colleague's browser would
later be asked to load, had the interface ever shown it.

**Fix:** a hook on `/sign-up/email` applies the same name rule and refuses a
body carrying `image`, with 400. The form schema and both hooks
(`/sign-up/email`, `/update-user`) use the one rule. The refusal does not
reveal whether the address is already registered.

**Tests:** integration tests against the real HTTP handler.

### 5. Organization names not held to one line by the services (fixed)

**Where:** `createOrganization` and `updateOrganizationSettings` in
[`src/server/organizations/organizations.ts`](../src/server/organizations/organizations.ts).

The form limited the length; a hand-written request could store a name with
line breaks or direction overrides. The name is shown to other people and
placed in email subjects and bodies.

**Fix:** one rule
([`src/lib/organization-name.ts`](../src/lib/organization-name.ts)), applied
by the form schema and by both services.

**Tests:** unit and integration tests; an end-to-end test that replays a
forged request and finds the name unchanged.

### 6. Logging of unexpected errors (fixed)

**Where:** the action failure path, the auth dispatcher and handler, the CSV
export handler, and `src/server/db/health.ts`.

Most places logged only the class name of an unexpected error, which is not
enough to find the cause. The health probe logged the whole error object,
whose message can include connection details.

**Fix:** one function
([`src/lib/error-report.ts`](../src/lib/error-report.ts)) logs the class,
code, model, constraint target and first stack frames, and never the
message. See [Operations: Logs](operations.md#logs).

**Tests:** unit tests, including that a secret placed in an error's message
is absent from the log line.

### 7 to 17. Accepted

- **7. `'unsafe-inline'`.** See the next section.
- **8. Per-address sign-in limiting.** Five attempts a minute per client
  address, and no per-account lockout, by decision: a lockout lets anyone
  lock a known user out. The cost is that a password can be guessed slowly
  from many addresses; the 12-character minimum and Argon2id are the
  defence. Changing this is an authentication design change.
- **9. Seven-day sessions.** Sliding, database-backed, revocable per
  device, with a ten-minute freshness requirement on the destructive
  operations.
- **10. Plain session tokens.** Better Auth stores session tokens unhashed
  and has no option to do otherwise, so read access to the database or a
  backup allows session hijacking. Its `list-sessions` endpoint also returns
  the caller's own sessions with their tokens; the device list is built on
  it. An injected script in a signed-in page could read those, which the
  `HttpOnly` cookie would otherwise prevent. Mitigations: the policy below,
  no user-supplied markup anywhere, and immediate revocation. Fixing it
  means replacing or patching the session layer.
- **11. SMTP.** With `SMTP_SECURE` unset the connection upgrades to TLS when
  the server offers it and continues when it does not. Emails carry
  single-use, short-lived links, not passwords. Operators should use a
  provider that requires TLS.
- **12. Names in emails.** An invitation email names the inviter and the
  organization. Both are plain text (no markup, one line, no direction
  overrides after fixes 3 and 5) but can contain words or an address of
  their owner's choosing. Invitation sending is rate limited.
- **13. Address probing.** Inherent in letting people choose an address;
  creation attempts are rate limited per address and per user.
- **14. Health endpoint.** It runs one trivial query and returns two words.
  Put it behind the proxy's own limits if that matters to you.
- **15. Validation limits.** Listed in
  [Deployment](deployment.md#configuration).
- **16. `effect`.** See [Dependencies](#dependencies).
- **17. No row-level security.** Three layers enforce isolation (server-side
  tenant resolution, tenant-scoped services, composite foreign keys). RLS
  would be a fourth.

## The Content-Security-Policy

As served in production:

```
default-src 'self';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self';
connect-src 'self';
media-src 'self';
manifest-src 'self';
worker-src 'self';
frame-src 'none';
object-src 'none';
base-uri 'self';
form-action 'self';
frame-ancestors 'none'
```

There is no `'unsafe-eval'` in production. Development adds `'unsafe-eval'`
and WebSocket connections, which the development server's reloading needs.

With it come `Strict-Transport-Security: max-age=63072000;
includeSubDomains` (production only, so that localhost over plain HTTP keeps
working), a `Permissions-Policy` that denies all 22 features it names
(camera, microphone, geolocation, payment, USB and the rest),
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy` (`no-referrer` on pages whose address holds a token), and
`Cross-Origin-Opener-Policy: same-origin`.

**What the policy does.** Nothing loads from, connects to, or submits to
another origin: no script, style, font, frame, worker or request. No
plugins. No `eval`. The application cannot be framed. A `<base>` tag cannot
redirect relative addresses.

**Why `script-src` has `'unsafe-inline'`.** NEXUS uses Next.js Cache
Components: pages are prerendered and their request-specific parts are
streamed in. The framework delivers that streamed content, and the data the
page hydrates from, as inline `<script>` elements whose content differs on
every response. The theme script that prevents a flash of the wrong colour
scheme is inline too.

- A **nonce** would have to be new for each response, which is only
  possible when every page is rendered entirely on request. That would give
  up prerendering for the whole application, and was ruled out.
- **Hashes** cannot cover scripts whose content is different every time.

So inline scripts are allowed. What this gives up: if an attacker found a
way to inject markup into a page, an inline script in it would run. What
still stands: it could not load code from elsewhere or send what it read to
another origin by `fetch`, form, frame or worker. And the precondition is
hard to meet: React escapes everything it renders, the application never
renders user-supplied HTML, and there is no `dangerouslySetInnerHTML` on
user data.

**Why `style-src` has `'unsafe-inline'`.** Charts (Recharts) and the
organization's brand colour are applied with `style` attributes, and two
interface libraries (the toast and the popup positioning) insert `<style>`
elements at runtime. Injected styles cannot run code.

**What would remove them.** A framework release that can put a nonce on
streamed content of a prerendered page, or giving up prerendering.

`upgrade-insecure-requests` is not set: the application makes no
cross-origin or plain-HTTP requests to upgrade, HSTS covers the origin, and
the directive would break the documented local trial over plain HTTP.

## Dependencies

`npm audit` before and after this review: **3 high**, unchanged. All three
are one advisory, GHSA-7589-6fvf-x4pw in `effect`, counted once for each
package in the chain `prisma` → `@prisma/config` → `effect`.

- `npm audit fix` (without `--force`) changes nothing: `@prisma/config`
  pins `effect` to exactly 3.20.0, and Prisma 7.10.1 is the newest 7.10
  release.
- `npm audit fix --force` would downgrade Prisma to 6, a major change, and
  was not run. No `overrides` entry was added: it would create a
  combination Prisma has not released.
- Exposure: the package is reached only through the Prisma command-line
  tool (`prisma generate` at install, `prisma migrate deploy` at deploy).
  It is not in the application image (it is in the one-shot migrator image)
  and does not run while requests are served; the tool's only input is this
  repository's own configuration. This is an assessment, not a fix.

Details, and the earlier `cross-spawn` advisory that was fixed, are in
[Known limitations: Dependencies](known-limitations.md#dependencies).

## Not covered

- No independent review and no penetration test.
- No automated dependency or container-image scanning in CI.
- The reverse proxy and host are the operator's; nothing here reviews them.
- Denial of service beyond the per-address rate limits.
