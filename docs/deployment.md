# Deployment

NEXUS runs as one container next to PostgreSQL. This guide covers a single
host with Docker Compose, which is what the repository ships and what is
tested. Nothing here needs Kubernetes, a message broker or a paid service.

**HTTPS is required.** The application does not terminate TLS. It must sit
behind a reverse proxy that does (nginx, Caddy, a cloud load balancer), and
it refuses to start in production with an `APP_URL` that is not `https://`
(localhost is the one exception, for trying the image on your own machine).
Session cookies are `Secure`, and every response carries
`Strict-Transport-Security`.

## What ships

| File | Purpose |
| ---- | ------- |
| [`Dockerfile`](../Dockerfile) | Multi-stage build on `node:24-bookworm-slim`. Two targets: `runner` (the application) and `migrator` (applies migrations and exits) |
| [`docker-compose.prod.yml`](../docker-compose.prod.yml) | PostgreSQL 17, the one-shot migration step, and the application |
| [`.dockerignore`](../.dockerignore) | Keeps `.env` files, `.git`, tests and documentation out of the build context |

The application image:

- runs as the unprivileged `node` user (uid 1000), on a read-only root
  filesystem with every Linux capability dropped (set in the compose file);
- contains the standalone Next.js server and its static files only: no
  source, no tests, no development dependencies, no Prisma CLI;
- contains no secret and no configuration. Everything is read from the
  environment when the container starts;
- has a `HEALTHCHECK` that calls `/api/health`, which answers 200 only when
  the database is reachable.

The standalone output is produced only when `NEXT_OUTPUT=standalone` is set,
which the Dockerfile does. `npm run build` and `npm run start` outside Docker
are unchanged.

## Configuration

All server configuration is declared and validated in
[`src/lib/env.ts`](../src/lib/env.ts). A missing or malformed variable fails
with a message naming every problem. Validation runs when the server starts
([`src/instrumentation.ts`](../src/instrumentation.ts)), so a misconfigured
deployment exits immediately instead of failing on its first request.
`next build` needs no runtime configuration. `.env.example` is the documented
template for development; `.env` is git-ignored.

| Variable            | Used by            | Notes                                  |
| ------------------- | ------------------ | -------------------------------------- |
| `APP_URL`           | app                | Public base URL, no trailing slash. Must be https in production (except localhost) |
| `DATABASE_URL`      | app, Prisma CLI    | `postgresql://` connection string. The production compose file builds it from `POSTGRES_PASSWORD` |
| `AUTH_SECRET`       | app                | Signs sessions and verification links; 32+ characters. The example value is refused in production |
| `AUTH_PROXY_SECRET` | app                | Secret your reverse proxy sends; 32+ characters. See [Client IP and reverse proxies](authentication.md#client-ip-and-reverse-proxies) |
| `AUTH_TRUSTED_PROXIES` | app             | Proxy IPs or CIDR ranges |
| `AUTH_IP_HEADER`    | app                | Header carrying the client IP. Default `x-forwarded-for`. Production requires at least one of these three (except on localhost) |
| `SMTP_HOST`, `SMTP_PORT` | app           | Default to Mailpit in development; required in production |
| `SMTP_USER`, `SMTP_PASSWORD` | app       | Optional; set both or neither          |
| `SMTP_SECURE`       | app                | `true` for implicit TLS (port 465)     |
| `EMAIL_FROM`        | app                | Sender address; required in production |
| `POSTGRES_PASSWORD` | docker-compose.prod | Password of the production database. Required; no default |
| `APP_PORT`          | docker-compose.prod | Loopback port the application is published on. Default 3000 |
| `NEXUS_VERSION`     | docker-compose.prod | Tag given to the images built. Default `latest` |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` | docker-compose (development) | Local development database only |

What validation does **not** check, and you must: that `AUTH_SECRET` is
random (it checks length and that it is not the example), that the SMTP
server offers TLS, and that a database on another host is reached over TLS
(add `sslmode=require` to `DATABASE_URL`). See
[Known limitations](known-limitations.md#deployment-and-operations).

## First deployment

On the host, with Docker and the repository checked out at the release tag:

```bash
git checkout v1.0.0

# Secrets come from the environment. Nothing has a default, and nothing is
# written into an image. Keep them in your secret manager, or in a file
# readable only by you that is NOT inside the repository:
#   docker compose --env-file /etc/nexus/production.env -f docker-compose.prod.yml ...
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export AUTH_SECRET="$(openssl rand -base64 32)"
export AUTH_PROXY_SECRET="$(openssl rand -base64 32)"
export APP_URL="https://nexus.example.com"
export SMTP_HOST="smtp.example.com" SMTP_PORT="587"
export SMTP_USER="..." SMTP_PASSWORD="..."
export EMAIL_FROM="NEXUS <no-reply@example.com>"
export NEXUS_VERSION="1.0.0"

docker compose -f docker-compose.prod.yml up -d --build
```

`POSTGRES_PASSWORD` is placed inside a connection URL, so use letters and
digits (as `openssl rand -hex` gives) or URL-encode it.

What happens, in order:

1. PostgreSQL starts and becomes healthy.
2. The `migrate` service runs `prisma migrate deploy` and exits. It applies
   the committed migrations that have not been applied yet, in order. It
   never creates a migration and never resets a database.
3. Only if that succeeded, the application starts. It validates its
   configuration and exits with a message if anything is wrong.

Check it:

```bash
docker compose -f docker-compose.prod.yml ps          # app: healthy; migrate: exited (0)
docker compose -f docker-compose.prod.yml logs migrate
curl -s http://127.0.0.1:3000/api/health              # {"status":"ok","database":"up",...}
```

The application is published on the loopback interface only
(`127.0.0.1:3000`), and PostgreSQL is not published at all. Nothing reaches
either from outside the host except through your reverse proxy.

## The reverse proxy

The proxy terminates TLS, forwards to `127.0.0.1:3000`, and tells the
application the client's address. A complete nginx example, with the reasons
for each line, is in
[Authentication: Client IP and reverse proxies](authentication.md#client-ip-and-reverse-proxies).
In short, the proxy must:

- redirect HTTP to HTTPS;
- set `X-Forwarded-For` (or your platform's header) itself, overwriting
  whatever the client sent;
- send `X-Nexus-Proxy-Secret` with the value of `AUTH_PROXY_SECRET`;
- pass `Host` and `X-Forwarded-Proto` through.

Rate limits are per client address. If the proxy is misconfigured so that
every request appears to come from one address, everyone shares one limit.

## Isolation from development

`docker-compose.prod.yml` declares its own project name, `nexus-prod`, so
its containers, network and volume (`nexus-prod_postgres_data`) are separate
from those of the development file (`nexus_postgres_data`). Starting,
stopping or removing one cannot affect the other, even on the same machine.

## Trying the production stack locally

With throwaway values, on a machine without a proxy:

```bash
export POSTGRES_PASSWORD="$(openssl rand -hex 24)" AUTH_SECRET="$(openssl rand -base64 32)"
export APP_URL=http://localhost:3200 APP_PORT=3200
export SMTP_HOST=localhost SMTP_PORT=1025 EMAIL_FROM="NEXUS <no-reply@nexus.example>"
docker compose -f docker-compose.prod.yml up -d --build
curl -i http://localhost:3200/api/health
docker compose -f docker-compose.prod.yml down -v     # removes nexus-prod's own volume only
```

`down -v` deletes the database of the `nexus-prod` project. Never run it
against a deployment whose data you want.

## Upgrading, rolling back, backing up

See [Operations](operations.md).
