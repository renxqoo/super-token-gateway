ARG NODE_IMAGE=node:26.13.0-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /app
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=127.0.0.1
ENV PORT=9090
ENV NODE_OPTIONS=--max-old-space-size=512
ENV ONEASTER_RUNTIME=bun
COPY --chown=node:node runtime/ ./
USER node
EXPOSE 9090
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||9090)+'/health/live').then(async r=>process.exit(r.status===200&&(await r.json()).live===true?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "if [ \"$ONEASTER_RUNTIME\" = \"node\" ]; then exec node server.js; else exec bun server.js; fi"]
