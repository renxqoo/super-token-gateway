import type { CurrencyCode } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type ChannelForcedStatus,
  type ChannelHealthEventKind,
  type ChannelRoutingPolicy,
  type ChannelSoftBudgetWindow,
  type FallbackSubsidyPolicy,
  type PricingSource,
  type UpstreamBalanceSnapshot,
  pgJsonb,
  pgTimestamptz,
} from "./columns.ts";
import { currencies } from "./currencies.ts";
import { organizations, users } from "./identity.ts";

export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: pgJsonb<unknown>("value").notNull(),
  updatedAt: pgTimestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    payload: pgJsonb<Record<string, unknown>>("payload")
      .notNull()
      .default(sql`'{}'::jsonb`),
    ip: text("ip"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("admin_audit_logs_created_idx").on(t.createdAt),
    index("admin_audit_logs_target_idx").on(t.targetType, t.targetId),
    index("admin_audit_logs_actor_idx").on(t.actorUserId),
    index("admin_audit_logs_org_created_idx")
      .on(t.organizationId, t.createdAt)
      .where(sql`${t.organizationId} IS NOT NULL`),
  ],
);

export const channels = pgTable(
  "channels",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text("name").notNull().unique(),
    providerPreset: text("provider_preset").notNull(),
    baseUrl: text("base_url").notNull(),
    routingPolicy: pgJsonb<ChannelRoutingPolicy>("routing_policy")
      .notNull()
      .default(sql`'{}'::jsonb`),
    costMultiplierBps: integer("cost_multiplier_bps").notNull().default(10000),
    softBudgetUsdAtoms: bigint("soft_budget_usd_atoms", { mode: "bigint" }),
    softBudgetCurrency: text("soft_budget_currency")
      .$type<CurrencyCode>()
      .notNull()
      .default("USD")
      .references(() => currencies.code, { onDelete: "restrict" }),
    softBudgetWindow: text("soft_budget_window").$type<ChannelSoftBudgetWindow>(),
    upstreamBalanceSnapshot: pgJsonb<UpstreamBalanceSnapshot>("upstream_balance_snapshot"),
    priority: integer("priority").notNull().default(100),
    weight: integer("weight").notNull().default(100),
    enabled: boolean("enabled").notNull().default(true),
    autoDisabledReason: text("auto_disabled_reason"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("channels_routing_policy_check", sql`jsonb_typeof(${t.routingPolicy}) = 'object'`),
    check("channels_cost_multiplier_bps_check", sql`${t.costMultiplierBps} > 0`),
    check(
      "channels_soft_budget_atoms_check",
      sql`${t.softBudgetUsdAtoms} IS NULL OR ${t.softBudgetUsdAtoms} >= 0`,
    ),
    check(
      "channels_soft_budget_window_check",
      sql`${t.softBudgetWindow} IS NULL OR ${t.softBudgetWindow} IN ('DAILY', 'MONTHLY')`,
    ),
    check(
      "channels_soft_budget_pair_check",
      sql`${t.softBudgetUsdAtoms} IS NULL OR ${t.softBudgetWindow} IS NOT NULL`,
    ),
    check("channels_weight_check", sql`${t.weight} >= 0`),
    check(
      "channels_upstream_balance_snapshot_check",
      sql`${t.upstreamBalanceSnapshot} IS NULL OR jsonb_typeof(${t.upstreamBalanceSnapshot}) = 'object'`,
    ),
  ],
);

export const channelKeys = pgTable(
  "channel_keys",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    encryptedSecret: text("encrypted_secret").notNull(),
    secretHint: text("secret_hint").notNull(),
    weight: integer("weight").notNull().default(100),
    enabled: boolean("enabled").notNull().default(true),
    cooldownUntil: pgTimestamptz("cooldown_until"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    lastErrorCode: text("last_error_code"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("channel_keys_channel_idx").on(t.channelId),
    check("channel_keys_weight_check", sql`${t.weight} >= 0`),
    check("channel_keys_consecutive_failures_check", sql`${t.consecutiveFailures} >= 0`),
  ],
);

export const channelRuntimeOverrides = pgTable(
  "channel_runtime_overrides",
  {
    channelId: uuid("channel_id")
      .primaryKey()
      .references(() => channels.id, { onDelete: "cascade" }),
    forcedStatus: text("forced_status").$type<ChannelForcedStatus>().notNull().default("NORMAL"),
    weightOverride: integer("weight_override"),
    priorityOverride: integer("priority_override"),
    reason: text("reason"),
    expiresAt: pgTimestamptz("expires_at"),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("channel_runtime_overrides_expires_idx")
      .on(t.expiresAt)
      .where(sql`${t.expiresAt} IS NOT NULL`),
    check(
      "channel_runtime_overrides_status_check",
      sql`${t.forcedStatus} IN ('NORMAL', 'DRAINING', 'DISABLED')`,
    ),
    check(
      "channel_runtime_overrides_weight_check",
      sql`${t.weightOverride} IS NULL OR ${t.weightOverride} >= 0`,
    ),
  ],
);

export const channelHealthEvents = pgTable(
  "channel_health_events",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    channelKeyId: uuid("channel_key_id").references(() => channelKeys.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").$type<ChannelHealthEventKind>().notNull(),
    httpStatus: integer("http_status"),
    latencyMs: integer("latency_ms"),
    errorCode: text("error_code"),
    detail: pgJsonb<Record<string, unknown>>("detail")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("channel_health_events_channel_created_idx").on(t.channelId, t.createdAt),
    index("channel_health_events_created_idx").on(t.createdAt),
    check(
      "channel_health_events_type_check",
      sql`${t.eventType} IN ('PROBE_OK', 'PROBE_FAIL', 'CIRCUIT_OPEN', 'CIRCUIT_RESET', 'SOFT_BUDGET_DISABLED', 'RUNTIME_OVERRIDE')`,
    ),
    check(
      "channel_health_events_http_status_check",
      sql`${t.httpStatus} IS NULL OR (${t.httpStatus} >= 100 AND ${t.httpStatus} <= 599)`,
    ),
    check(
      "channel_health_events_latency_check",
      sql`${t.latencyMs} IS NULL OR ${t.latencyMs} >= 0`,
    ),
    check("channel_health_events_detail_check", sql`jsonb_typeof(${t.detail}) = 'object'`),
  ],
);

export const models = pgTable(
  "models",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    publicId: text("public_id").notNull().unique(),
    displayName: text("display_name").notNull(),
    providerFamily: text("provider_family").notNull(),
    capabilities: text("capabilities")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    allowedOperations: text("allowed_operations")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    contextWindow: integer("context_window").notNull().default(128000),
    maxOutputTokens: integer("max_output_tokens").notNull().default(8192),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("models_context_window_check", sql`${t.contextWindow} > 0`),
    check("models_max_output_tokens_check", sql`${t.maxOutputTokens} > 0`),
  ],
);

export const modelRoutes = pgTable(
  "model_routes",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    modelId: uuid("model_id")
      .notNull()
      .references(() => models.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    upstreamModelId: text("upstream_model_id").notNull(),
    operations: text("operations")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    requestPolicy: pgJsonb<Record<string, unknown>>("request_policy")
      .notNull()
      .default(sql`'{}'::jsonb`),
    retryPolicy: pgJsonb<Record<string, unknown>>("retry_policy")
      .notNull()
      .default(sql`'{}'::jsonb`),
    fallbackSubsidyPolicy: pgJsonb<FallbackSubsidyPolicy>("fallback_subsidy_policy")
      .notNull()
      .default(sql`'{}'::jsonb`),
    priority: integer("priority").notNull().default(100),
    weight: integer("weight").notNull().default(100),
    enabled: boolean("enabled").notNull().default(true),
  },
  (t) => [
    unique("model_routes_model_channel_uidx").on(t.modelId, t.channelId),
    index("model_routes_channel_idx").on(t.channelId),
    check("model_routes_weight_check", sql`${t.weight} >= 0`),
    check("model_routes_request_policy_check", sql`jsonb_typeof(${t.requestPolicy}) = 'object'`),
    check("model_routes_retry_policy_check", sql`jsonb_typeof(${t.retryPolicy}) = 'object'`),
    check(
      "model_routes_fallback_subsidy_policy_check",
      sql`jsonb_typeof(${t.fallbackSubsidyPolicy}) = 'object'`,
    ),
  ],
);

export const pricingCatalog = pgTable(
  "pricing_catalog",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    modelId: uuid("model_id")
      .notNull()
      .references(() => models.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    effectiveFrom: pgTimestamptz("effective_from")
      .notNull()
      .default(sql`now()`),
    supplierRatesUsd: pgJsonb<Record<string, string>>("supplier_rates_usd").notNull(),
    customerRatesUsd: pgJsonb<Record<string, string>>("customer_rates_usd").notNull(),
    customerRatesPoints: pgJsonb<Record<string, string>>("customer_rates_points"),
    source: text("source").$type<PricingSource>().notNull().default("MANUAL"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    unique("pricing_catalog_model_version_uidx").on(t.modelId, t.version),
    index("pricing_catalog_model_effective_idx").on(t.modelId, t.effectiveFrom),
    check("pricing_catalog_version_check", sql`${t.version} >= 1`),
    check(
      "pricing_catalog_supplier_rates_check",
      sql`jsonb_typeof(${t.supplierRatesUsd}) = 'object'`,
    ),
    check(
      "pricing_catalog_customer_rates_usd_check",
      sql`jsonb_typeof(${t.customerRatesUsd}) = 'object'`,
    ),
    check(
      "pricing_catalog_customer_rates_points_check",
      sql`${t.customerRatesPoints} IS NULL OR jsonb_typeof(${t.customerRatesPoints}) = 'object'`,
    ),
    check("pricing_catalog_source_check", sql`${t.source} IN ('MANUAL', 'SYNC')`),
  ],
);
