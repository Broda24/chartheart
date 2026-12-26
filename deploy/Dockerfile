# syntax=docker/dockerfile:1

ARG NODE_VERSION=26
ARG PNPM_VERSION=12.30.1
ARG VERSION=0.3.0
ARG REVISION=local
ARG SOURCE=https://github.com/Broda24/chartheart

FROM node:${NODE_VERSION}-alpine AS base
ARG PNPM_VERSION
RUN npm install --global pnpm@${PNPM_VERSION}
WORKDIR /app

FROM base AS builder
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY THIRD-PARTY-NOTICES.md ./
COPY licenses ./licenses
COPY apps ./apps
COPY packages ./packages
COPY services ./services
RUN pnpm install --frozen-lockfile
RUN pnpm build
RUN pnpm prune --prod

FROM base AS runtime
ARG VERSION
ARG REVISION
ARG SOURCE
LABEL org.opencontainers.image.source="${SOURCE}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.title="Chartheart" \
      org.opencontainers.image.description="Self-hosted Chartheart market workstation core service (app and worker)"
ENV NODE_ENV=production
ENV CHARTHEART_WEB_DIST=/app/apps/web/dist
COPY --from=builder /app /app
RUN mkdir -p /var/lib/chartheart/backtest-spool/inbox \
      /var/lib/chartheart/backtest-spool/running \
      /var/lib/chartheart/backtest-spool/results \
      /var/lib/chartheart/backtest-spool/cancel \
      /var/lib/chartheart/backtest-spool/tmp \
    && chown -R node:node /var/lib/chartheart
USER node
EXPOSE 3000
CMD ["node", "apps/server/dist/main.js"]
