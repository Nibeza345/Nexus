# Operations

Commands assume the single-host deployment in [Deployment](deployment.md) and
that the variables it needs are set in the shell (Compose needs them for
every command, not only for `up`). `dc` below stands for
`docker compose -f docker-compose.prod.yml`.

## Health

`GET /api/health` is the one probe, for the container health check, a load
balancer or a monitor:

| State | Status | Body |
| ----- | ------ | ---- |
| The application can query its database | 200 | `{"status":"ok","database":"up","latencyMs":3}` |
| It cannot | 503 | `{"status":"degraded","database":"down"}` |

It is never cached (`Cache-Control: no-store`), needs no sign-in, and says
nothing else: no version, no host name, no error text. The reason for a
failure is in the log.

When the database is down the application stays up. Pages that are
prerendered (sign-in, sign-up) still load; anything that needs data fails
with the error page or a 500 from the auth API, and recovers by itself when
the database returns. The Docker health check marks the container
`unhealthy` after three failed probes (about 90 seconds); Compose does not
restart an unhealthy container, which is correct here, because restarting
the application does not fix a database.

## Logs

The application writes to standard output and standard error, and Docker
keeps them:

```bash
dc logs -f app
dc logs --since 1h app | grep 'unexpected error'
```

There is no logging library and no log shipping; point your collector at the
container's output if you have one.

An unexpected server error is one line:

```
[action] unexpected error {"operation":"createInvoice","error":{"name":"PrismaClientKnownRequestError","code":"P1001","model":"Invoice","at":["at ...","at ..."]}}
```

- The scope in brackets says where it was caught: `action` (a Server
  Action), `auth` (the auth API or an auth action), `analytics-export` (a CSV export),
  `health` (the database probe).
- The error is described by its class, its code, the model and constraint
  target if it is a database error, and the first stack frames.
- **The message of the error is not logged.** Database error messages can
  quote the values of the failing statement. Nor are request bodies,
  passwords, tokens, cookies or session ids.
- Prisma itself also prints `prisma:error` lines when it cannot reach the
  database. They name the operation and the host, not data.
- A page that fails to render shows a reference ("Reference: 1234567890").
  Next.js logs that failure itself, with the same value as the error's
  `digest`, which is how a report from a user is matched to a log line.
  Unlike the lines above, that entry is written by the framework and does
  include the error's message and stack. The browser receives the reference
  only.
- If an email cannot be sent, the failure is logged with the kind of email
  and the SMTP error. That line can include the recipient's address; treat
  the logs as personal data.

Expected refusals (a permission denied, a validation failure, a rate limit)
are not logged as errors. Security-relevant actions inside an organization
are in its activity log, in the database, not in the process log.

## Backup

Everything NEXUS stores is in PostgreSQL. There are no uploaded files.

```bash
# A compressed, consistent snapshot, taken while the application runs.
dc exec -T postgres pg_dump -U nexus -d nexus -Fc > "nexus-$(date +%F).dump"
```

- Keep backups off the host, encrypted. A backup contains everything a
  database reader could see, including session tokens (see
  [Known limitations](known-limitations.md#authentication)).
- Back up before every upgrade.
- Back up `AUTH_SECRET` with your other secrets, separately from the
  database. Without it, sessions and outstanding email links stop working,
  but no data is lost.

## Restore

A restore replaces the database. Stop the application first so nothing
writes during it.

```bash
dc stop app
dc exec -T postgres dropdb -U nexus --if-exists nexus
dc exec -T postgres createdb -U nexus nexus
dc exec -T postgres pg_restore -U nexus -d nexus --no-owner < nexus-2026-12-04.dump
dc run --rm migrate          # applies any migration newer than the backup
dc start app
```

Test a restore before you need one: restore into a scratch database
(`createdb -U nexus nexus_restore_test`, then `pg_restore -d
nexus_restore_test`) and count the rows of a table you know.

A dump taken with `-Fc` includes the triggers and constraints the
application relies on (the append-only audit trail, the ownership
invariant, the finance rules). Do not restore with `--disable-triggers`
unless you are restoring a complete, consistent dump, and never to edit
data afterwards.

## Upgrade

```bash
dc exec -T postgres pg_dump -U nexus -d nexus -Fc > "before-upgrade-$(date +%F).dump"
git fetch --tags && git checkout v1.0.1          # the new release
export NEXUS_VERSION=1.0.1
dc up -d --build
dc logs migrate && dc ps
```

`up` rebuilds both images, runs the migration step, and replaces the
application container only if the migrations succeeded. If they fail, the
old application container has already been stopped by then: read `dc logs
migrate`, and either fix the cause or roll back.

There is a short interruption while the container is replaced. People stay
signed in: sessions are in the database.

Migrations in this repository are additive and are never edited after they
are published, so the schema only moves forward.

## Rollback

There are no down-migrations. Which rollback applies depends on whether the
release you are leaving added a migration (compare `prisma/migrations`
between the two tags).

**The release added no migration.** Run the previous version; the schema is
the same.

```bash
git checkout v1.0.0 && export NEXUS_VERSION=1.0.0
dc up -d --build
```

**The release added a migration.** The older application has never seen the
newer schema. Because migrations are additive, it will often still work,
but that is not promised. The supported path is to restore the backup taken
before the upgrade, which loses what was written since:

```bash
git checkout v1.0.0 && export NEXUS_VERSION=1.0.0
dc build
# then the Restore steps above, with before-upgrade-....dump
```

Because the old images are tagged with their version
(`nexus:1.0.0`, `nexus-migrator:1.0.0`), they are still on the host after an
upgrade and need no rebuild if the source is unchanged.

## Database tuning

Defaults are adequate at the scale NEXUS is built for. One setting is worth
knowing: PostgreSQL's JIT compilation can cost more than it saves on the
activity timeline's count for a very large organization (see
[Database: Performance review](database.md#performance-review) and
[Known limitations](known-limitations.md#deployment-and-operations)).
Setting `jit = off` for the database removes that cost; it is an OLTP
workload and does not benefit from JIT.

## Rotating secrets

- **`AUTH_SECRET`:** set the new value and restart. Everyone is signed out,
  and outstanding verification and reset links stop working.
- **`AUTH_PROXY_SECRET`:** change it in the proxy and the application
  together; between the two, client addresses are not trusted and people
  share one rate limit.
- **`POSTGRES_PASSWORD`:** the variable sets the password only when the
  volume is first created. To change it later, run
  `ALTER USER nexus PASSWORD '...'` in the database, then update the
  variable and restart the application.
- **SMTP credentials:** set and restart.
