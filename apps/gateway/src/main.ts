import { createDbPool } from "@gateway/db";
import { createGatewayApp } from "./app.ts";
import { loadGatewayConfig } from "./config.ts";

const config = loadGatewayConfig();
const db = createDbPool(config.databaseUrl, "gateway", { max: config.dbMaxConnections });
const gateway = createGatewayApp({ db, config });

await gateway.start();

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: gateway.app.fetch,
  idleTimeout: 120,
});

console.log(
  JSON.stringify({
    service: "gateway",
    instance_id: config.instanceId,
    host: config.host,
    port: server.port,
    redis_enabled: Boolean(config.redisUrl),
  }),
);

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  await server.stop();
  await gateway.close();
  await db.close({ timeout: 5 });
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
