import { createHmac } from "node:crypto";
import type { PricingSyncSource } from "@gateway/providers";
import { parseEncryptionKeyring, validateCidr, type EncryptionKeyring } from "@gateway/runtime";

export type WorkerConfig = {
  readonly databaseUrl: string;
  readonly redisUrl: string | undefined;
  readonly redisKeyPrefix: string;
  readonly port: number;
  readonly host: string;
  readonly encryptionKeyring: EncryptionKeyring | null;
  readonly dbMaxConnections: number;
  readonly leaderLockKey: number;
  readonly orphanSweepIntervalMs: number;
  readonly reconcileIntervalMs: number;
  readonly rollupIntervalMs: number;
  readonly billingMaintenanceIntervalMs: number;
  readonly channelHealthIntervalMs: number;
  readonly asyncTasksIntervalMs: number;
  readonly alertsIntervalMs: number;
  readonly usageMonitorIntervalMs: number;
  readonly requestLogRetentionDays: number;
  readonly pricingSyncIntervalMs: number;
  readonly pricingSyncSource: PricingSyncSource | undefined;
  readonly pricingSyncUrl: string | undefined;
  readonly pricingSyncMarkupBps: number;
  readonly partitionRunwayTargetMonths: number;
  readonly alertWebhookUrl: string | undefined;
  readonly alertSigningSecret: string;
  readonly allowPrivateWebhooks: boolean;
  readonly allowPrivateUpstream: boolean;
  readonly privateUpstreamCidrs: readonly string[];
};

function parseIntInRange(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no") return false;
  throw new TypeError(`Invalid boolean value: ${raw}`);
}

function parsePricingSource(raw: string | undefined): PricingSyncSource | undefined {
  if (!raw || raw.trim() === "") return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "openrouter" || normalized === "litellm") return normalized;
  throw new TypeError(`Invalid WORKER_PRICING_SYNC_SOURCE: ${raw}`);
}

function parseCidrs(raw: string | undefined): string[] {
  if (!raw || raw.trim() === "") return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function resolveWorkerAlertSigningSecret(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const explicit = env.ALERT_SIGNING_SECRET?.trim();
  if (explicit) return explicit;
  const keyPepper = env.KEY_PEPPER?.trim();
  if (keyPepper) {
    return createHmac("sha256", keyPepper).update("alert-signing-v1").digest("hex");
  }
  const insecureLocalDev = parseBool(env.INSECURE_LOCAL_DEV, false);
  if (env.NODE_ENV?.trim().toLowerCase() === "production" && !insecureLocalDev) {
    throw new Error("ALERT_SIGNING_SECRET or KEY_PEPPER is required in production");
  }
  return createHmac("sha256", "stg-local-dev-alert-key").update("alert-signing-v1").digest("hex");
}

export function loadWorkerConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): WorkerConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const rawKeys = env.ENCRYPTION_KEYS?.trim();
  const portRaw = env.WORKER_HEALTH_PORT ?? env.PORT;
  const hostRaw = env.WORKER_HEALTH_HOST?.trim() || env.HOST?.trim();
  const portVarName = env.WORKER_HEALTH_PORT !== undefined ? "WORKER_HEALTH_PORT" : "PORT";

  return {
    databaseUrl,
    redisUrl: env.REDIS_URL?.trim() || undefined,
    redisKeyPrefix: env.REDIS_KEY_PREFIX?.trim() || "stg",
    port: parseIntInRange(portRaw, 8082, 0, 65535, portVarName),
    host: hostRaw || "0.0.0.0",
    encryptionKeyring: rawKeys ? parseEncryptionKeyring(rawKeys) : null,
    dbMaxConnections: parseIntInRange(env.WORKER_DB_MAX, 8, 3, 16, "WORKER_DB_MAX"),
    leaderLockKey: parseIntInRange(
      env.WORKER_LEADER_LOCK_KEY,
      88421001,
      1,
      2_147_483_647,
      "WORKER_LEADER_LOCK_KEY",
    ),
    orphanSweepIntervalMs: parseIntInRange(
      env.WORKER_ORPHAN_SWEEP_MS,
      30_000,
      500,
      300_000,
      "WORKER_ORPHAN_SWEEP_MS",
    ),
    reconcileIntervalMs: parseIntInRange(
      env.WORKER_RECONCILE_MS,
      60_000,
      1_000,
      600_000,
      "WORKER_RECONCILE_MS",
    ),
    rollupIntervalMs: parseIntInRange(env.WORKER_ROLLUP_MS, 1_000, 100, 60_000, "WORKER_ROLLUP_MS"),
    billingMaintenanceIntervalMs: parseIntInRange(
      env.WORKER_BILLING_MAINTENANCE_MS,
      60_000,
      1_000,
      3_600_000,
      "WORKER_BILLING_MAINTENANCE_MS",
    ),
    channelHealthIntervalMs: parseIntInRange(
      env.WORKER_CHANNEL_HEALTH_MS,
      30_000,
      1_000,
      300_000,
      "WORKER_CHANNEL_HEALTH_MS",
    ),
    asyncTasksIntervalMs: parseIntInRange(
      env.WORKER_ASYNC_TASKS_MS,
      10_000,
      500,
      300_000,
      "WORKER_ASYNC_TASKS_MS",
    ),
    alertsIntervalMs: parseIntInRange(
      env.WORKER_ALERTS_MS,
      30_000,
      500,
      300_000,
      "WORKER_ALERTS_MS",
    ),
    usageMonitorIntervalMs: parseIntInRange(
      env.WORKER_USAGE_MONITOR_MS,
      60_000,
      500,
      3_600_000,
      "WORKER_USAGE_MONITOR_MS",
    ),
    requestLogRetentionDays: parseIntInRange(
      env.WORKER_REQUEST_LOG_RETENTION_DAYS,
      30,
      1,
      3650,
      "WORKER_REQUEST_LOG_RETENTION_DAYS",
    ),
    pricingSyncIntervalMs: parseIntInRange(
      env.WORKER_PRICING_SYNC_MS,
      0,
      0,
      86_400_000,
      "WORKER_PRICING_SYNC_MS",
    ),
    pricingSyncSource: parsePricingSource(env.WORKER_PRICING_SYNC_SOURCE),
    pricingSyncUrl: env.WORKER_PRICING_SYNC_URL?.trim() || undefined,
    pricingSyncMarkupBps: parseIntInRange(
      env.WORKER_PRICING_SYNC_MARKUP_BPS,
      0,
      0,
      1_000_000,
      "WORKER_PRICING_SYNC_MARKUP_BPS",
    ),
    partitionRunwayTargetMonths: parseIntInRange(
      env.WORKER_PARTITION_RUNWAY_MONTHS,
      3,
      1,
      12,
      "WORKER_PARTITION_RUNWAY_MONTHS",
    ),
    alertWebhookUrl: env.ALERT_WEBHOOK_URL?.trim() || undefined,
    alertSigningSecret: resolveWorkerAlertSigningSecret(env),
    allowPrivateWebhooks: parseBool(env.ALLOW_PRIVATE_WEBHOOKS, false),
    allowPrivateUpstream: parseBool(env.ALLOW_PRIVATE_UPSTREAM, false),
    privateUpstreamCidrs: parseCidrs(env.PRIVATE_UPSTREAM_CIDRS).map((entry) =>
      validateCidr(entry),
    ),
  };
}
