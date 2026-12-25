import { createRedisQuotaGuard } from "@gateway/billing";
import { createDbPool } from "@gateway/db";
import { loadWorkerConfig } from "./config.ts";
import { createWorkerHttpHandler, createWorkerRunner } from "./runner.ts";

export async function startWorker(): Promise<void> {
  const config = loadWorkerConfig();
  const db = createDbPool(config.databaseUrl, "worker", { max: config.dbMaxConnections });
  const quotaGuard = config.redisUrl
    ? createRedisQuotaGuard(config.redisUrl, {
        keyPrefix: config.redisKeyPrefix,
        enableEscrowLeases: false,
      })
    : null;

  const runner = createWorkerRunner({
    db,
    quotaGuard,
    redisUrl: config.redisUrl,
    redisKeyPrefix: config.redisKeyPrefix,
    keyring: config.encryptionKeyring,
    leaderLockKey: config.leaderLockKey,
    orphanSweepIntervalMs: config.orphanSweepIntervalMs,
    reconcileIntervalMs: config.reconcileIntervalMs,
    rollupIntervalMs: config.rollupIntervalMs,
    billingMaintenanceIntervalMs: config.billingMaintenanceIntervalMs,
    channelHealthIntervalMs: config.channelHealthIntervalMs,
    asyncTasksIntervalMs: config.asyncTasksIntervalMs,
    alertsIntervalMs: config.alertsIntervalMs,
    usageMonitorIntervalMs: config.usageMonitorIntervalMs,
    requestLogRetentionDays: config.requestLogRetentionDays,
    pricingSyncIntervalMs: config.pricingSyncIntervalMs,
    pricingSyncSource: config.pricingSyncSource,
    pricingSyncUrl: config.pricingSyncUrl,
    pricingSyncMarkupBps: config.pricingSyncMarkupBps,
    partitionRunwayTargetMonths: config.partitionRunwayTargetMonths,
    alertWebhookUrl: config.alertWebhookUrl,
    alertSigningSecret: config.alertSigningSecret,
    allowPrivateWebhooks: config.allowPrivateWebhooks,
    allowPrivateUpstream: config.allowPrivateUpstream,
    privateUpstreamCidrs: config.privateUpstreamCidrs,
  });

  await runner.start();

  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    fetch: createWorkerHttpHandler({ db, quotaGuard, runner }),
  });

  console.log(
    JSON.stringify({
      service: "worker",
      leader: runner.isLeader(),
      host: config.host,
      port: server.port,
    }),
  );

  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    await server.stop();
    await runner.stop();
    if (quotaGuard) await quotaGuard.close().catch(() => undefined);
    await db.close({ timeout: 5 });
    process.exit(0);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

if (import.meta.main) {
  await startWorker();
}
