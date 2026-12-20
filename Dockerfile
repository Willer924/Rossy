# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24-slim

# Stage 1: Build Web Companion frontend bundle
FROM ${NODE_IMAGE} AS web-builder
WORKDIR /build
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/protocol/package.json ./packages/protocol/
COPY packages/mcp-server/package.json ./packages/mcp-server/
COPY apps/server/package.json ./apps/server/
COPY apps/desktop/package.json ./apps/desktop/
RUN npm ci
COPY packages ./packages
COPY apps/desktop ./apps/desktop
RUN npm run mcp:build && npm --workspace @rossy/desktop run build

# Stage 2: Lightweight Production Sync Server + Web Companion
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4310 \
    ROSSY_AUTH_MODE=strict \
    ROSSY_SEED_DEMO=false \
    ROSSY_SERVE_WEB=true \
    ROSSY_DB_PATH=/data/rossy.sqlite \
    ROSSY_WEB_DIST_DIR=/app/web

COPY package.json ./
COPY packages/protocol ./packages/protocol
COPY packages/mcp-server ./packages/mcp-server
COPY packages/plugins ./packages/plugins
COPY packages/skill ./packages/skill
COPY apps/server ./apps/server
COPY deploy/docker-entrypoint.sh /usr/local/bin/rossy-entrypoint.sh
COPY --from=web-builder /build/packages/mcp-server/dist ./packages/mcp-server/dist
COPY --from=web-builder /build/apps/desktop/dist ./web

RUN chmod +x /usr/local/bin/rossy-entrypoint.sh \
    && mkdir -p /data \
    && chown -R node:node /app /data

VOLUME ["/data"]
EXPOSE 4310

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4310/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/local/bin/rossy-entrypoint.sh"]
