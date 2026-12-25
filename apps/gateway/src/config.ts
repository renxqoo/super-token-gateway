import { availableParallelism } from "node:os";
import type { PiiGuardMode } from "@gateway/providers";
import { parseEncryptionKeyring, validateCidr, type EncryptionKeyring } from "@gateway/runtime";

export type RequestLogMode = "errors_only" | "all";
export type InferenceLogMode = "full" | "errors_only" | "off";
export type RoutingStrategy = "cost" | "latency" | "throughput" | "priority";
export type ModerationFailurePolicy = "fail_open" | "fail_closed";

export type GatewayConfig = {
  readonly databaseUrl: string;
  readonly redisUrl: string | undefined;
  readonly redisKeyPrefix: string;
  readonly port: number;
  readonly host: string;
  readonly encryptionKeyring: EncryptionKeyring;
  readonly keyPepper: string;
  readonly piiGuardMode: PiiGuardMode;
  readonly moderationWebhookUrl: string | undefined;
  readonly moderationWebhookTimeoutMs: number;
  readonly moderationFailurePolicy: ModerationFailurePolicy;
  readonly requestLogMode: RequestLogMode;
  readonly inferenceLogMode: InferenceLogMode;
  readonly instanceId: string;
  readonly gatewayWorkers: number;
  readonly dbMaxConnections: number;
  readonly upstreamMaxConnections: number;
  readonly upstreamDialConcurrency: number;
  readonly adaptiveLowFlushMs: number;
  readonly adaptiveHighFlushMs: number;
  readonly batchMaxSize: number;
  readonly settlementLanes: number;
  readonly allowPrivateUpstream: boolean;
  readonly privateUpstreamCidrs: readonly string[];
  readonly trustedProxyCidrs: readonly string[];
  readonly maxBodyBytes: number;
  readonly maxInFlight: number;
  readonly connectTimeoutMs: number;
  readonly firstContentTimeoutMs: number;
  readonly streamIdleTimeoutMs: number;
  readonly holdTtlMs: number;
  readonly holdRenewIntervalMs: number;
  readonly settlementTimeoutMs: number;
  readonly snapshotRefreshMs: number;
  readonly apiKeyCacheTtlMs: number;
  readonly minClampedOutputTokens: number;
  readonly defaultRoutingStrategy: RoutingStrategy;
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

function parsePiiMode(raw: string | undefined): PiiGuardMode {
  if (!raw || raw.trim() === "") return "off";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "off" || normalized === "redact" || normalized === "block") {
    return normalized;
  }
  throw new TypeError(`Invalid PII_GUARD_MODE: ${raw}`);
}

function parseRequestLogMode(raw: string | undefined): RequestLogMode {
  if (!raw || raw.trim() === "") return "errors_only";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "errors_only" || normalized === "all") return normalized;
  throw new TypeError(`Invalid REQUEST_LOG_MODE: ${raw}`);
}

function parseInferenceLogMode(raw: string | undefined): InferenceLogMode {
  if (!raw || raw.trim() === "") return "errors_only";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "full" || normalized === "errors_only" || normalized === "off") {
    return normalized;
  }
  throw new TypeError(`Invalid INFERENCE_LOG_MODE: ${raw}`);
}

function parseModerationFailurePolicy(raw: string | undefined): ModerationFailurePolicy {
  if (!raw || raw.trim() === "") return "fail_closed";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "fail_open" || normalized === "fail_closed") return normalized;
  throw new TypeError(`Invalid MODERATION_FAILURE_POLICY: ${raw}`);
}

function parseRoutingStrategy(raw: string | undefined): RoutingStrategy {
  if (!raw || raw.trim() === "") return "priority";
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "cost" ||
    normalized === "latency" ||
    normalized === "throughput" ||
    normalized === "priority"
  ) {
    return normalized;
  }
  throw new TypeError(`Invalid DEFAULT_ROUTING_STRATEGY: ${raw}`);
}

function parseGatewayWorkers(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 1;
  if (raw.trim().toLowerCase() === "auto") {
    return Math.max(1, Math.min(64, availableParallelism()));
  }
  return parseIntInRange(raw, 1, 1, 64, "GATEWAY_WORKERS");
}

function parseCidrs(raw: string | undefined): string[] {
  if (!raw || raw.trim() === "") return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function loadGatewayConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): GatewayConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }
  const rawEncryptionKeys = env.ENCRYPTION_KEYS?.trim();
  if (!rawEncryptionKeys) {
    throw new Error("ENCRYPTION_KEYS is required");
  }
  const keyPepper = env.KEY_PEPPER?.trim();
  if (!keyPepper) {
    throw new Error("KEY_PEPPER is required");
  }
  const redisUrl = env.REDIS_URL?.trim() || undefined;
  const moderationWebhookUrl = env.MODERATION_WEBHOOK_URL?.trim() || undefined;
  const instanceId =
    env.GATEWAY_INSTANCE_ID?.trim() || `gw-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const adaptiveLowFlushMs = parseIntInRange(
    env.ADAPTIVE_LOW_FLUSH_MS,
    1,
    0,
    50,
    "ADAPTIVE_LOW_FLUSH_MS",
  );
  const adaptiveHighFlushMs = parseIntInRange(
    env.ADAPTIVE_HIGH_FLUSH_MS,
    3,
    adaptiveLowFlushMs,
    100,
    "ADAPTIVE_HIGH_FLUSH_MS",
  );

  const maxInFlight = parseIntInRange(env.MAX_IN_FLIGHT, 4096, 1, 100_000, "MAX_IN_FLIGHT");
  const defaultUpstreamMaxConnections = Math.min(65_535, Math.max(1024, maxInFlight));

  return {
    databaseUrl,
    redisUrl,
    redisKeyPrefix: env.REDIS_KEY_PREFIX?.trim() || "stg",
    port: parseIntInRange(env.PORT, 8080, 0, 65535, "PORT"),
    host: env.HOST?.trim() || "0.0.0.0",
    encryptionKeyring: parseEncryptionKeyring(rawEncryptionKeys),
    keyPepper,
    piiGuardMode: parsePiiMode(env.PII_GUARD_MODE),
    moderationWebhookUrl,
    moderationWebhookTimeoutMs: parseIntInRange(
      env.MODERATION_WEBHOOK_TIMEOUT_MS,
      1500,
      100,
      30_000,
      "MODERATION_WEBHOOK_TIMEOUT_MS",
    ),
    moderationFailurePolicy: parseModerationFailurePolicy(env.MODERATION_FAILURE_POLICY),
    requestLogMode: parseRequestLogMode(env.REQUEST_LOG_MODE),
    inferenceLogMode: parseInferenceLogMode(env.INFERENCE_LOG_MODE),
    instanceId,
    gatewayWorkers: parseGatewayWorkers(env.GATEWAY_WORKERS),
    dbMaxConnections: parseIntInRange(env.DB_MAX_CONNECTIONS, 12, 1, 64, "DB_MAX_CONNECTIONS"),
    upstreamMaxConnections: parseIntInRange(
      env.UPSTREAM_MAX_CONNECTIONS,
      defaultUpstreamMaxConnections,
      64,
      65_535,
      "UPSTREAM_MAX_CONNECTIONS",
    ),
    upstreamDialConcurrency: parseIntInRange(
      env.UPSTREAM_DIAL_CONCURRENCY,
      256,
      8,
      4096,
      "UPSTREAM_DIAL_CONCURRENCY",
    ),
    adaptiveLowFlushMs,
    adaptiveHighFlushMs,
    batchMaxSize: parseIntInRange(env.BATCH_MAX_SIZE, 256, 1, 1024, "BATCH_MAX_SIZE"),
    settlementLanes: parseIntInRange(env.SETTLEMENT_LANES, 4, 1, 16, "SETTLEMENT_LANES"),
    allowPrivateUpstream: parseBool(env.ALLOW_PRIVATE_UPSTREAM, false),
    privateUpstreamCidrs: parseCidrs(env.PRIVATE_UPSTREAM_CIDRS).map((entry) =>
      validateCidr(entry),
    ),
    trustedProxyCidrs: parseCidrs(env.TRUSTED_PROXY_CIDRS).map((entry) => validateCidr(entry)),
    maxBodyBytes: parseIntInRange(
      env.MAX_BODY_BYTES,
      16 * 1024 * 1024,
      4096,
      128 * 1024 * 1024,
      "MAX_BODY_BYTES",
    ),
    maxInFlight,
    connectTimeoutMs: parseIntInRange(
      env.CONNECT_TIMEOUT_MS,
      5_000,
      100,
      60_000,
      "CONNECT_TIMEOUT_MS",
    ),
    firstContentTimeoutMs: parseIntInRange(
      env.FIRST_CONTENT_TIMEOUT_MS,
      60_000,
      500,
      1_800_000,
      "FIRST_CONTENT_TIMEOUT_MS",
    ),
    streamIdleTimeoutMs: parseIntInRange(
      env.STREAM_IDLE_TIMEOUT_MS,
      60_000,
      500,
      1_800_000,
      "STREAM_IDLE_TIMEOUT_MS",
    ),
    holdTtlMs: parseIntInRange(env.HOLD_TTL_MS, 30_000, 5_000, 300_000, "HOLD_TTL_MS"),
    holdRenewIntervalMs: parseIntInRange(
      env.HOLD_RENEW_INTERVAL_MS,
      10_000,
      1_000,
      60_000,
      "HOLD_RENEW_INTERVAL_MS",
    ),
    settlementTimeoutMs: parseIntInRange(
      env.SETTLEMENT_TIMEOUT_MS,
      10_000,
      500,
      60_000,
      "SETTLEMENT_TIMEOUT_MS",
    ),
    snapshotRefreshMs: parseIntInRange(
      env.SNAPSHOT_REFRESH_MS,
      30_000,
      1_000,
      300_000,
      "SNAPSHOT_REFRESH_MS",
    ),
    apiKeyCacheTtlMs: parseIntInRange(
      env.API_KEY_CACHE_TTL_MS,
      30_000,
      500,
      300_000,
      "API_KEY_CACHE_TTL_MS",
    ),
    minClampedOutputTokens: parseIntInRange(
      env.MIN_CLAMPED_OUTPUT_TOKENS,
      16,
      1,
      4096,
      "MIN_CLAMPED_OUTPUT_TOKENS",
    ),
    defaultRoutingStrategy: parseRoutingStrategy(env.DEFAULT_ROUTING_STRATEGY),
  };
}
