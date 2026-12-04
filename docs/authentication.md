# Authentication

Better Auth handles identity only: credentials, sessions, email verification
and password reset. Organizations, membership and permissions are NEXUS code
(see [Organizations and access control](organizations-and-access-control.md)).
The whole configuration is one function,
[`createAuthOptions`](../src/server/auth/options.ts), which the integration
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
([`src/features/auth/actions.ts`](../src/features/auth/actions.ts)), which
validate with Zod and call `dispatchAuth()`. That function sends the request
through Better Auth's HTTP handler in-process rather than calling its API
directly, because the handler is where rate limiting, origin checks and
request hooks run. The same handler is also served at `/api/auth/*`. Both
paths enter through `authHandler()`, which attributes the request to a client
address first. The one exception is confirming an email, which is a
server-side call from the confirmation page's action and has no HTTP route.

**Reading the session.** Use `getSession()` or `requireSession()` from
[`src/server/auth/session.ts`](../src/server/auth/session.ts). They check the
database on every request and never expose the session token. Because they
read request headers, a component that calls them must render inside
`<Suspense>`. `src/proxy.ts` redirects requests that have no session cookie
at all, as a shortcut; it is not the security boundary.

## Client IP and reverse proxies

Rate limits are per client IP address, and the same address is recorded on
each session. The application has to be told where that address comes from,
because it cannot find out for itself:

- It never sees the TCP connection. Next.js fills `X-Forwarded-For` from the
  socket **only when the header is absent**. If a client sends the header,
  Next.js passes the client's value through unchanged.
- So a forwarded header is client input unless something in front of the app
  controls it.

NEXUS therefore resolves the address itself
([`src/server/auth/client-ip.ts`](../src/server/auth/client-ip.ts)) and only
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

### Example: nginx in front of the app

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

## Known limitations

See [Known limitations: Authentication](known-limitations.md#authentication).
