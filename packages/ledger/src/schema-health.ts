import {
  bigint,
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { channels, pgJsonb, pgTimestamptz } from "./schema-catalog.ts";

export const channelProbeClaims = pgTable("channel_probe_claims", {
  channelId: uuid("channel_id")
    .primaryKey()
    .references(() => channels.id, { onDelete: "cascade" }),
  nextProbeAt: pgTimestamptz("next_probe_at").notNull(),
  claimId: uuid("claim_id"),
  recoveryVersion: text("recovery_version"),
  consecutiveSuccesses: integer("consecutive_successes").notNull().default(0),
});

const routeQuarantines = pgTable(
  "route_quarantines",
  {
    scope: text("scope").notNull(),
    scopeId: uuid("scope_id").notNull(),
    operation: text("operation").notNull(),
    reason: text("reason").notNull(),
    originChannelId: uuid("origin_channel_id").notNull(),
    originRouteId: uuid("origin_route_id").notNull(),
    originOperation: text("origin_operation").notNull(),
    originStream: boolean("origin_stream").notNull(),
    configuration: text("configuration").notNull(),
    incidentId: uuid("incident_id").notNull().defaultRandom(),
    retryAt: pgTimestamptz("retry_at").notNull(),
    observedAt: pgTimestamptz("observed_at").notNull(),
    leaseId: uuid("lease_id"),
    leaseUntil: pgTimestamptz("lease_until"),
    probeTarget: text("probe_target"),
    consecutiveSuccesses: integer("consecutive_successes").notNull().default(0),
    verifiedRoutes: pgJsonb<Record<string, number>>("verified_routes")
      .notNull()
      .default(sql`'{}'::jsonb`),
    resolvedAt: pgTimestamptz("resolved_at"),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.scopeId, t.operation, t.reason] }),
    check("route_quarantines_scope_check", sql`${t.scope} IN ('route', 'channel', 'account')`),
    check(
      "route_quarantines_reason_check",
      sql`${t.reason} IN ('auth_error', 'upstream_quota_depleted', 'model_unavailable')`,
    ),
    check("route_quarantines_check", sql`(${t.scope} = 'route') = (${t.operation} <> '')`),
    index("route_quarantines_resolved_at_idx").on(t.resolvedAt),
  ],
);

export const channelHealthMinuteRollups = pgTable(
  "channel_health_minute_rollups",
  {
    bucketMinute: pgTimestamptz("bucket_minute").notNull(),
    nodeId: text("node_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    model: text("model").notNull().default(""),
    subsidyCurrency: text("subsidy_currency").notNull().default(""),
    attemptsTotal: bigint("attempts_total", { mode: "number" }).notNull().default(0),
    successTotal: bigint("success_total", { mode: "number" }).notNull().default(0),
    completeDeliveries: bigint("complete_deliveries", { mode: "number" }).notNull().default(0),
    connectFailures: bigint("connect_failures", { mode: "number" }).notNull().default(0),
    fundingFailures: bigint("funding_failures", { mode: "number" }).notNull().default(0),
    quotaDepletedFailures: bigint("quota_depleted_failures", { mode: "number" })
      .notNull()
      .default(0),
    authFailures: bigint("auth_failures", { mode: "number" }).notNull().default(0),
    rateLimitFailures: bigint("rate_limit_failures", { mode: "number" }).notNull().default(0),
    saturatedFailures: bigint("saturated_failures", { mode: "number" }).notNull().default(0),
    upstream5xxFailures: bigint("upstream_5xx_failures", { mode: "number" }).notNull().default(0),
    logicalStreamFailures: bigint("logical_stream_failures", { mode: "number" })
      .notNull()
      .default(0),
    firstContentTimeouts: bigint("first_content_timeouts", { mode: "number" }).notNull().default(0),
    streamInterruptions: bigint("stream_interruptions", { mode: "number" }).notNull().default(0),
    clientErrors: bigint("client_errors", { mode: "number" }).notNull().default(0),
    clientAborts: bigint("client_aborts", { mode: "number" }).notNull().default(0),
    failoverOutTotal: bigint("failover_out_total", { mode: "number" }).notNull().default(0),
    failoverInSuccessTotal: bigint("failover_in_success_total", { mode: "number" })
      .notNull()
      .default(0),
    inPlaceCacheRetries: bigint("in_place_cache_retries", { mode: "number" }).notNull().default(0),
    ambiguousRetryBlocked: bigint("ambiguous_retry_blocked", { mode: "number" })
      .notNull()
      .default(0),
    marginGuardBlocked: bigint("margin_guard_blocked", { mode: "number" }).notNull().default(0),
    subsidyLossAtoms: numeric("subsidy_loss_atoms", { precision: 38, scale: 0 })
      .notNull()
      .default("0"),
    ttftBuckets: bigint("ttft_buckets", { mode: "number" })
      .array()
      .notNull()
      .default(sql`ARRAY[0,0,0,0,0,0,0,0,0,0,0,0,0,0]::bigint[]`),
    ttftSumMs: bigint("ttft_sum_ms", { mode: "number" }).notNull().default(0),
    ttftCount: bigint("ttft_count", { mode: "number" }).notNull().default(0),
    outputTokensTotal: bigint("output_tokens_total", { mode: "number" }).notNull().default(0),
    generationMsTotal: bigint("generation_ms_total", { mode: "number" }).notNull().default(0),
    inputTokensTotal: bigint("input_tokens_total", { mode: "number" }).notNull().default(0),
    cachedInputTokensTotal: bigint("cached_input_tokens_total", { mode: "number" })
      .notNull()
      .default(0),
    cacheWriteTokensTotal: bigint("cache_write_tokens_total", { mode: "number" })
      .notNull()
      .default(0),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    primaryKey({ columns: [t.bucketMinute, t.nodeId, t.channelId, t.model, t.subsidyCurrency] }),
    index("channel_health_minute_rollups_channel_idx").on(t.channelId, t.bucketMinute.desc()),
    index("channel_health_minute_rollups_bucket_idx").on(t.bucketMinute.desc()),
  ],
);

export const channelHealthEvents = pgTable(
  "channel_health_events",
  {
    id: uuid("id").primaryKey(),
    occurredAt: pgTimestamptz("occurred_at")
      .notNull()
      .default(sql`now()`),
    nodeId: text("node_id").notNull(),
    channelId: uuid("channel_id"),
    accountId: uuid("account_id"),
    model: text("model"),
    eventType: text("event_type").notNull(),
    severity: text("severity").$type<"info" | "warn" | "critical">().notNull(),
    reason: text("reason"),
    detail: pgJsonb<Record<string, unknown>>("detail")
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [
    index("channel_health_events_channel_idx")
      .on(t.channelId, t.occurredAt.desc(), t.id.desc())
      .where(sql`${t.channelId} IS NOT NULL`),
    index("channel_health_events_occurred_idx").on(t.occurredAt.desc(), t.id.desc()),
  ],
);

export const channelHealthSchema = {
  channelHealthMinuteRollups,
  channelHealthEvents,
  channelProbeClaims,
  routeQuarantines,
};
