# syntax=docker/dockerfile:1.7
# Multi-stage build for linux/arm64 (Oracle Ampere A1). Debian bookworm-slim keeps
# Prisma's engines on glibc + OpenSSL 3 (linux-arm64-openssl-3.0.x), no musl surprises.
#
#   target "app"    -> Next.js dashboard + server actions   (next start, port 3000)
#   target "worker" -> Matrix sync loop / automation / Telegram / nightly Opus (+ prisma CLI for migrations)

ARG NODE_IMAGE=node:22-bookworm-slim

FROM --platform=linux/arm64 ${NODE_IMAGE} AS base
ENV NEXT_TELEMETRY_DISABLED=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---- dependencies (cached until package*.json / schema change)
FROM base AS deps
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit

# ---- build: prisma client + next build + esbuild worker bundle
FROM deps AS build
COPY . .
RUN npm run build

# ---- production node_modules only (prisma CLI is a prod dep for `migrate deploy`)
FROM deps AS prod-deps
RUN npm prune --omit=dev && npx prisma generate

# ---- shared runtime
FROM base AS runtime
ENV NODE_ENV=production TZ=Asia/Seoul
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node prisma ./prisma
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]

FROM runtime AS app
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/next.config.mjs ./next.config.mjs
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]

FROM runtime AS worker
COPY --from=build --chown=node:node /app/dist ./dist
CMD ["node", "--enable-source-maps", "dist/worker.cjs"]
