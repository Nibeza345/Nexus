# syntax=docker/dockerfile:1

# NEXUS production image.
#
# Debian (bookworm-slim), not Alpine: password hashing uses the
# @node-rs/argon2 native addon, whose prebuilt binary for glibc is the one
# npm installs here.
#
# Two images come out of this file:
#   --target runner    the application (default; the last stage)
#   --target migrator  a one-shot image that applies database migrations
#
# Nothing secret is copied in or baked in. Configuration is read from the
# environment when a container starts; see docs/deployment.md.

ARG NODE_IMAGE=node:24-bookworm-slim

# --- Dependencies -------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# `npm ci` runs `prisma generate` (postinstall), which needs the schema and
# the Prisma configuration, and writes the client to src/generated/prisma.
# Prisma's migration engine links against OpenSSL, which the slim image lacks.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json prisma7.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# --- Build --------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production \
    NEXT_OUTPUT=standalone
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/generated ./src/generated
COPY . .
# The build reads no runtime configuration and connects to nothing.
RUN npm run build

# --- Migrations (one-shot) ----------------------------------------------------
# Applies the committed migrations with `prisma migrate deploy` and exits.
# It never creates a migration and never resets a database.
FROM ${NODE_IMAGE} AS migrator
WORKDIR /app
ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json prisma7.config.ts ./
COPY --chown=node:node prisma ./prisma
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

# --- Application ----------------------------------------------------------------
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# The self-contained server and only the files it needs, owned by the
# unprivileged user the image already has.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
# 200 only when the application can reach its database.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server.js"]
