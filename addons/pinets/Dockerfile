# syntax=docker/dockerfile:1
#
# Separately built, AGPL-3.0-only PineTS add-on image.
# Used by the optional `pinets-preview` HTTP preview service and the isolated
# `pinets-worker` spool backtest sandbox (network none, read-only rootfs).
# The core Chartheart image never includes this code.

ARG NODE_VERSION=26
ARG VERSION=0.3.0
ARG REVISION=local
ARG SOURCE=https://github.com/Broda24/chartheart

FROM node:${NODE_VERSION}-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.mjs index.html server.mjs ./
COPY src ./src
COPY scripts ./scripts
COPY LICENSE NOTICE VELA-LICENSE VELA-NOTICE ./
RUN npm run build

FROM node:${NODE_VERSION}-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:${NODE_VERSION}-alpine AS runtime
ARG VERSION
ARG REVISION
ARG SOURCE
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8090
LABEL org.opencontainers.image.source="${SOURCE}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.title="Chartheart PineTS add-on (AGPL-3.0-only)" \
      org.opencontainers.image.description="Optional AGPL-3.0-only PineTS preview and isolated backtest sandbox add-on; separate image and SBOM, disabled by default" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/package-lock.json ./package-lock.json
COPY --from=builder /app/server.mjs ./server.mjs
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/LICENSE ./LICENSE
COPY --from=builder /app/NOTICE ./NOTICE
COPY --from=builder /app/VELA-LICENSE ./VELA-LICENSE
COPY --from=builder /app/VELA-NOTICE ./VELA-NOTICE
COPY --from=prod-deps /app/node_modules ./node_modules
COPY sandbox.mjs ./sandbox.mjs
COPY backtest-child.mjs ./backtest-child.mjs
COPY engine.mjs ./engine.mjs
RUN mkdir -p /spool/inbox /spool/running /spool/results /spool/cancel /spool/tmp \
    && chown -R node:node /spool
USER node
EXPOSE 8090
CMD ["node", "server.mjs"]
