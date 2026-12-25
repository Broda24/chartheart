# syntax=docker/dockerfile:1
#
# Separately built, AGPL-3.0-only PineTS preview add-on image.
# Iterative add-on image; the core Chartheart image never includes this code.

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
      org.opencontainers.image.description="Optional AGPL-3.0-only PineTS preview add-on; separate image and SBOM, disabled by default" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/package-lock.json ./package-lock.json
COPY --from=builder /app/server.mjs ./server.mjs
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/LICENSE ./LICENSE
COPY --from=builder /app/NOTICE ./NOTICE
COPY --from=builder /app/VELA-LICENSE ./VELA-LICENSE
COPY --from=builder /app/VELA-NOTICE ./VELA-NOTICE
USER node
EXPOSE 8090
CMD ["node", "server.mjs"]
