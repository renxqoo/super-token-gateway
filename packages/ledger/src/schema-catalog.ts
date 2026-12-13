import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type {
  AdaptiveRoutingSetting,
  ModifierKind,
  ModifierLayer,
  ModifierMatch,
  Pricing,
  PricingSpec,
  StackingPolicy,
  TimeWindow,
} from "@gateway/kernel";
import type { Operation } from "@gateway/ai/values";
import type {
  AdapterOverrides,
  BillingAccountRoutingPreferences,
  ChannelRuntimeOverrideMode,
  PluginCapability,
  PluginKind,
  PluginPipelineStep,
  PriceBasis,
  PriceSide,
  RouteRetryPolicy,
  RoutingStrategy,
  WebhookPluginConfig,
} from "./types.ts";
import type { ProviderPluginConfig } from "@gateway/ai";

export function pgJsonb<T>(name: string) {
  return customType<{ data: T; driverData: T }>({
    dataType() {
      return "jsonb";
    },
    toDriver(value: T): T {
      return value;
    },
    fromDriver(value: unknown): T {
      if (typeof value === "string") {
        try {
          return JSON.parse(value) as T;
        } catch {
          return value as T;
        }
      }
      return value as T;
    },
  })(name);
}

export function pgTimestamptz(name: string) {
  return customType<{ data: string; driverData: Date | string }>({
    dataType() {
      return "timestamp with time zone";
    },
    toDriver(value: string): string {
      return value;
    },
    fromDriver(value: Date | string): string {
      if (value instanceof Date) return value.toISOString();
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
    },
  })(name);
}

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Uint8Array): Uint8Array {
    return value;
  },
  fromDriver(value: unknown): Uint8Array {
    if (value instanceof Uint8Array) return value;
    if (typeof value === "string" && value.startsWith("\\x")) {
      return new Uint8Array(Buffer.from(value.slice(2), "hex"));
    }
    return new Uint8Array(value as ArrayBufferLike);
  },
});

export const schemaMigrations = pgTable("schema_migrations", {
  version: integer("version").primaryKey(),
  checksum: text("checksum").notNull(),
  manifest: pgJsonb<Record<string, unknown>>("manifest").notNull(),
  appliedAt: pgTimestamptz("applied_at")
    .notNull()
    .default(sql`now()`),
});

export const configEpoch = pgTable("config_epoch", {
  id: smallint("id").primaryKey(),
  version: bigint("version", { mode: "number" }).notNull().default(1),
  lineageToken: uuid("lineage_token")
    .notNull()
    .default(sql`gen_random_uuid()`),
  requestReservationPolicy: pgJsonb<import("@gateway/kernel").PublishedRequestReservationPolicy>(
    "request_reservation_policy",
  ),
  updatedAt: pgTimestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

export const billingAccounts = pgTable("billing_accounts", {
  id: uuid("id").primaryKey(),
  externalRef: text("external_ref").unique(),
  customerGroupId: text("customer_group_id"),
  routingPreferences: pgJsonb<BillingAccountRoutingPreferences>("routing_preferences")
    .notNull()
    .default(sql`'{}'::jsonb`),
  name: text("name").notNull(),
  currency: text("currency").notNull().default("USD"),
  rpm: integer("rpm").notNull(),
  tpm: bigint("tpm", { mode: "number" }).notNull(),
  concurrency: integer("concurrency").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  sourceRevision: integer("source_revision").notNull().default(0),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updatedAt: pgTimestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

export const consoleOrganizationAdmission = pgTable("console_organization_admission", {
  organizationId: uuid("organization_id").primaryKey(),
  suspended: boolean("suspended").notNull(),
  sourceRevision: integer("source_revision").notNull(),
});

export const enterpriseAccounts = pgTable("enterprise_accounts", {
  billingAccountId: uuid("billing_account_id")
    .primaryKey()
    .references(() => billingAccounts.id),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const enterpriseMembers = pgTable(
  "enterprise_members",
  {
    id: uuid("id").primaryKey(),
    billingAccountId: uuid("billing_account_id")
      .notNull()
      .references(() => enterpriseAccounts.billingAccountId),
    userId: uuid("user_id").notNull(),
    suspended: boolean("suspended").notNull().default(false),
    sourceRevision: integer("source_revision").notNull().default(1),
    revokedAt: pgTimestamptz("revoked_at"),
  },
  (t) => [
    unique().on(t.billingAccountId, t.id),
    check("enterprise_members_source_revision_check", sql`${t.sourceRevision} > 0`),
    uniqueIndex("enterprise_members_active_user_idx")
      .on(t.billingAccountId, t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey(),
    billingAccountId: uuid("billing_account_id")
      .notNull()
      .references(() => billingAccounts.id),
    name: text("name").notNull(),
    resourceScopeId: uuid("resource_scope_id"),
    enterpriseMemberId: uuid("enterprise_member_id"),
    verifier: text("verifier").notNull().unique(),
    prefix: text("prefix").notNull(),
    role: text("role")
      .$type<"ADMIN" | "BILLING" | "INVOKER" | "VIEWER">()
      .notNull()
      .default("INVOKER"),
    allowedCidrs: text("allowed_cidrs")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    models: text("models")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    operations: text("operations")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    rpm: integer("rpm"),
    tpm: bigint("tpm", { mode: "number" }),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    enabled: boolean("enabled").notNull().default(true),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    spendLimitAtoms: numeric("spend_limit_atoms", { precision: 38, scale: 0 }),
    spendLimitWindow: text("spend_limit_window")
      .$type<"LIFETIME" | "DAILY" | "MONTHLY">()
      .notNull()
      .default("LIFETIME"),
    spendWindowStart: pgTimestamptz("spend_window_start")
      .notNull()
      .default(sql`now()`),
    spentAtoms: numeric("spent_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    spendWindowChangedAt: pgTimestamptz("spend_window_changed_at")
      .notNull()
      .default(sql`now()`),
    monthlyWindowStart: pgTimestamptz("monthly_window_start")
      .notNull()
      .default(sql`now()`),
    monthlySpentAtoms: numeric("monthly_spent_atoms", { precision: 38, scale: 0 })
      .notNull()
      .default("0"),
    lifetimeWindowStart: pgTimestamptz("lifetime_window_start")
      .notNull()
      .default(sql`now()`),
    lifetimeSpentAtoms: numeric("lifetime_spent_atoms", { precision: 38, scale: 0 })
      .notNull()
      .default("0"),
    reservedAtoms: numeric("reserved_atoms", { precision: 38, scale: 0 }).notNull().default("0"),
    sourceRevision: integer("source_revision").notNull().default(0),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("api_keys_billing_account_idx").on(t.billingAccountId),
    foreignKey({
      name: "api_keys_enterprise_member_fk",
      columns: [t.billingAccountId, t.enterpriseMemberId],
      foreignColumns: [enterpriseMembers.billingAccountId, enterpriseMembers.id],
    }),
  ],
);

export const upstreamAccounts = pgTable("upstream_accounts", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull().unique(),
  state: text("state")
    .$type<"ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED">()
    .notNull()
    .default("ACTIVE"),
  revision: numeric("revision", { precision: 38, scale: 0 }).notNull().default("0"),
  sourceRevision: integer("source_revision").notNull().default(0),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updatedAt: pgTimestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

export const plugins = pgTable(
  "plugins",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    capability: text("capability").$type<PluginCapability>().notNull().default("CONTENT"),
    kind: text("kind").$type<PluginKind>().notNull(),
    digest: text("digest").notNull(),
    wasmBytes: bytea("wasm_bytes"),
    webhookConfig: pgJsonb<WebhookPluginConfig | null>("webhook_config"),
    providerConfig: pgJsonb<ProviderPluginConfig | null>("provider_config"),
    signature: text("signature"),
    signingKeyId: text("signing_key_id"),
    manifest: pgJsonb<Record<string, unknown>>("manifest")
      .notNull()
      .default(sql`'{}'::jsonb`),
    enabled: boolean("enabled").notNull().default(false),
    builtin: boolean("builtin").notNull().default(false),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [unique("plugins_name_version_key").on(t.name, t.version)],
);

export const providerRevisionReplacements = pgTable("provider_revision_replacements", {
  oldId: uuid("old_id")
    .primaryKey()
    .references(() => plugins.id),
  newId: uuid("new_id")
    .notNull()
    .unique()
    .references(() => plugins.id),
});

export const configReleases = pgTable("config_releases", {
  id: uuid("id").primaryKey(),
  requestDigest: text("request_digest").notNull(),
  actor: text("actor").notNull(),
  configEpoch: bigint("config_epoch", { mode: "number" })
    .notNull()
    .unique("plugin_releases_config_epoch_key"),
  expectedNodes: uuid("expected_nodes")
    .array()
    .notNull()
    .default(sql`'{}'`),
  kind: text("kind").$type<"PLUGIN" | "ROUTE" | "MODEL">().notNull().default("PLUGIN"),
  modelName: text("model_name"),
  changes: pgJsonb<unknown[]>("changes").notNull(),
  rollbackOf: uuid("rollback_of").references((): AnyPgColumn => configReleases.id),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const pluginRevocations = pgTable("plugin_revocations", {
  pluginId: uuid("plugin_id").primaryKey(),
  actor: text("actor").notNull(),
  reason: text("reason").notNull(),
  configEpoch: bigint("config_epoch", { mode: "number" }).notNull(),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const gatewayConfigNodes = pgTable("gateway_config_nodes", {
  id: uuid("id").primaryKey(),
  appliedEpoch: bigint("applied_epoch", { mode: "number" }).notNull(),
  lastSeenAt: pgTimestamptz("last_seen_at")
    .notNull()
    .default(sql`clock_timestamp()`),
  stoppedAt: pgTimestamptz("stopped_at"),
});

export const configReleaseAcks = pgTable(
  "config_release_acks",
  {
    configEpoch: bigint("config_epoch", { mode: "number" })
      .notNull()
      .references(() => configReleases.configEpoch),
    nodeId: uuid("node_id")
      .notNull()
      .references(() => gatewayConfigNodes.id),
    appliedAt: pgTimestamptz("applied_at")
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [primaryKey({ columns: [t.configEpoch, t.nodeId] })],
);

export const channels = pgTable(
  "channels",
  {
    id: uuid("id").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => upstreamAccounts.id),
    name: text("name").notNull(),
    adapterVersionId: uuid("adapter_version_id")
      .notNull()
      .references(() => plugins.id),
    baseUrl: text("base_url").notNull(),
    secretCiphertext: text("secret_ciphertext").notNull(),
    rpm: integer("rpm").notNull(),
    concurrency: integer("concurrency").notNull(),
    state: text("state").$type<import("@gateway/kernel").ChannelState>().notNull().default("DRAFT"),
    connectionRevision: bigint("connection_revision", { mode: "number" }).notNull().default(1),
    verifiedConnectionRevision: bigint("verified_connection_revision", { mode: "number" }),
    routingPolicy: pgJsonb<Record<string, unknown>>("routing_policy")
      .notNull()
      .default(sql`'{}'::jsonb`),
    adapterConfig: pgJsonb<AdapterOverrides>("adapter_config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    configRevision: bigint("config_revision", { mode: "number" }).notNull().default(1),
    sourceRevision: integer("source_revision").notNull().default(0),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("channels_account_idx").on(t.accountId)],
);

export const models = pgTable("models", {
  name: text("name").primaryKey(),
  creationId: uuid("creation_id"),
  operations: text("operations").array().$type<Operation[]>().notNull(),
  routingStrategy: text("routing_strategy").$type<RoutingStrategy>().notNull().default("WEIGHTED"),
  adaptiveRouting: pgJsonb<AdaptiveRoutingSetting>("adaptive_routing"),
  maxOutputTokens: integer("max_output_tokens").notNull(),
  contextLength: integer("context_length"),
  enabled: boolean("enabled").notNull().default(true),
  managedByRelease: boolean("managed_by_release").notNull().default(false),
  sourceRevision: integer("source_revision").notNull().default(0),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const priceVersions = pgTable("price_versions", {
  id: uuid("id").primaryKey(),
  side: text("side").$type<PriceSide>().notNull(),
  currency: text("currency").notNull(),
  basis: text("basis").$type<PriceBasis>().notNull().default("PROVIDER_USAGE"),
  rates: pgJsonb<Pricing["rates"]>("rates").notNull(),
  ceilings: pgJsonb<Record<string, string>>("ceilings")
    .notNull()
    .default(sql`'{}'::jsonb`),
  pricingSpec: pgJsonb<PricingSpec | null>("pricing_spec"),
  sourceDigest: text("source_digest").notNull(),
  createdAt: pgTimestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const pricingModifiers = pgTable(
  "pricing_modifiers",
  {
    id: uuid("id").primaryKey(),
    layer: text("layer").$type<ModifierLayer>().notNull(),
    kind: text("kind").$type<ModifierKind>().notNull(),
    stacking: text("stacking").$type<StackingPolicy>().notNull(),
    priority: integer("priority").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    effectiveFrom: timestamp("effective_from", { withTimezone: true, mode: "date" }),
    effectiveTo: timestamp("effective_to", { withTimezone: true, mode: "date" }),
    timeWindows: pgJsonb<TimeWindow[] | null>("time_windows"),
    match: pgJsonb<ModifierMatch>("match")
      .notNull()
      .default(sql`'{}'::jsonb`),
    multiplierNumerator: numeric("multiplier_numerator", { precision: 38, scale: 0 }),
    multiplierDenominator: numeric("multiplier_denominator", { precision: 38, scale: 0 }),
    rateCardPriceVersionId: uuid("rate_card_price_version_id").references(() => priceVersions.id),
    sourceRevision: integer("source_revision").notNull().default(0),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("pricing_modifiers_enabled_idx")
      .on(t.layer, t.priority, t.id)
      .where(sql`${t.enabled}`),
  ],
);

export const fxRateVersions = pgTable(
  "fx_rate_versions",
  {
    id: uuid("id").primaryKey(),
    baseCurrency: text("base_currency").notNull(),
    quoteCurrency: text("quote_currency").notNull(),
    rateNumerator: numeric("rate_numerator", { precision: 38, scale: 0 }).notNull(),
    rateDenominator: numeric("rate_denominator", { precision: 38, scale: 0 }).notNull(),
    cancelledBy: uuid("cancelled_by"),
    createdImmediately: boolean("created_immediately"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    effectiveFrom: timestamp("effective_from", { withTimezone: true, mode: "date" }).notNull(),
    effectiveTo: timestamp("effective_to", { withTimezone: true, mode: "date" }),
    sourceDigest: text("source_digest").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("fx_rate_versions_pair_effective_uniq")
      .on(t.baseCurrency, t.quoteCurrency, t.effectiveFrom)
      .where(sql`${t.cancelledAt} IS NULL`),
    index("fx_rate_versions_pair_effective_idx").on(
      t.baseCurrency,
      t.quoteCurrency,
      t.effectiveFrom,
      t.id,
    ),
  ],
);

export const routes = pgTable(
  "routes",
  {
    id: uuid("id").primaryKey(),
    modelName: text("model_name")
      .notNull()
      .references(() => models.name),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id),
    upstreamModel: text("upstream_model").notNull(),
    operationAllowlist: text("operation_allowlist").array().$type<Operation[]>(),
    priority: integer("priority").notNull().default(0),
    weight: doublePrecision("weight").notNull().default(1),
    billingPriceId: uuid("billing_price_id")
      .notNull()
      .references(() => priceVersions.id),
    costVersionId: uuid("cost_version_id")
      .notNull()
      .references(() => priceVersions.id),
    requestPolicy: pgJsonb<Record<string, unknown>>("request_policy")
      .notNull()
      .default(sql`'{}'::jsonb`),
    adapterOverrides: pgJsonb<AdapterOverrides>("adapter_overrides")
      .notNull()
      .default(sql`'{}'::jsonb`),
    pluginPipeline: pgJsonb<PluginPipelineStep[]>("plugin_pipeline")
      .notNull()
      .default(sql`'[]'::jsonb`),
    retryPolicy: pgJsonb<RouteRetryPolicy>("retry_policy")
      .notNull()
      .default(sql`'{}'::jsonb`),
    enabled: boolean("enabled").notNull().default(true),
    managedByRelease: boolean("managed_by_release").notNull().default(false),
    sourceRevision: integer("source_revision").notNull().default(0),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("routes_model_lookup_idx")
      .on(t.modelName, t.priority)
      .where(sql`${t.enabled}`),
  ],
);

export const channelRuntimeOverrides = pgTable("channel_runtime_overrides", {
  channelId: uuid("channel_id")
    .primaryKey()
    .references(() => channels.id, { onDelete: "cascade" }),
  mode: text("mode").$type<ChannelRuntimeOverrideMode>().notNull().default("NORMAL"),
  weightFactor: numeric("weight_factor", { precision: 5, scale: 4 }).notNull().default("1.0000"),
  reason: text("reason"),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});
