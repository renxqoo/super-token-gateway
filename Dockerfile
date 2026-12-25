FROM oven/bun:1.5.0-alpine AS builder
WORKDIR /app

COPY package.json bun.lock tsconfig.json bunfig.toml ./
COPY apps/gateway/package.json apps/gateway/
COPY apps/worker/package.json apps/worker/
COPY apps/console-api/package.json apps/console-api/
COPY apps/mock-providers/package.json apps/mock-providers/
COPY apps/front-client/package.json apps/front-client/
COPY apps/front-admin/package.json apps/front-admin/
COPY packages/ai/package.json packages/ai/
COPY packages/console-ui/package.json packages/console-ui/
COPY packages/kernel/package.json packages/kernel/
COPY packages/contracts/package.json packages/contracts/
COPY packages/runtime/package.json packages/runtime/
COPY packages/db/package.json packages/db/
COPY packages/billing/package.json packages/billing/
COPY packages/payments/package.json packages/payments/
COPY packages/providers/package.json packages/providers/

RUN bun install --frozen-lockfile

COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts

RUN bun run build

FROM oven/bun:1.5.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV TZ=UTC

COPY --from=builder --chown=bun:bun /app/dist/gateway ./dist/gateway
COPY --from=builder --chown=bun:bun /app/dist/worker ./dist/worker
COPY --from=builder --chown=bun:bun /app/dist/console-api ./dist/console-api
COPY --from=builder --chown=bun:bun /app/dist/mock-providers ./dist/mock-providers
COPY --from=builder --chown=bun:bun /app/dist/tools ./dist/tools
COPY --from=builder --chown=bun:bun /app/dist/manifest.json ./dist/manifest.json

USER bun
EXPOSE 8080 8082 8092 8093
CMD ["bun", "dist/gateway/main.js"]

FROM caddy:2-alpine AS proxy
COPY infra/Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /app/dist/front-client /srv/front-client
COPY --from=builder /app/dist/front-admin /srv/front-admin
EXPOSE 80 443
