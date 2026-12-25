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

FROM alpine:3.21 AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV TZ=UTC

RUN apk add --no-cache ca-certificates libgcc libstdc++ tzdata \
  && addgroup -g 1000 -S stg \
  && adduser -u 1000 -S stg -G stg

COPY --from=builder --chown=stg:stg /app/dist/bin/stg-server ./dist/bin/stg-server
COPY --from=builder --chown=stg:stg /app/dist/manifest.json ./dist/manifest.json

USER stg
EXPOSE 8080 8082 8092 8093
CMD ["/app/dist/bin/stg-server", "gateway"]

FROM caddy:2-alpine AS proxy
COPY infra/Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /app/dist/front-client /srv/front-client
COPY --from=builder /app/dist/front-admin /srv/front-admin
EXPOSE 80 443
