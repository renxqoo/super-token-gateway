import type {
  CurrencyCode,
  ModifierMatch,
  PricingSpec,
  Rational,
  TimeWindow,
} from "@gateway/kernel";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { models } from "./catalog.ts";
import {
  type ModifierKind,
  type ModifierLayer,
  type ModifierStacking,
  type OrgOverrideKind,
  type PriceBasis,
  type PriceSide,
  type PricingSource,
  pgJsonb,
  pgTimestamptz,
} from "./columns.ts";
import { currencies } from "./currencies.ts";
import { organizations } from "./identity.ts";

export const priceVersions = pgTable(
  "price_versions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    modelId: uuid("model_id").references(() => models.id, { onDelete: "cascade" }),
    operation: text("operation").notNull().default("*"),
    side: text("side").$type<PriceSide>().notNull(),
    currency: text("currency")
      .$type<CurrencyCode>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    basis: text("basis").$type<PriceBasis>().notNull().default("PROVIDER_USAGE"),
    rates: pgJsonb<Record<string, Rational>>("rates")
      .notNull()
      .default(sql`'{}'::jsonb`),
    ceilings: pgJsonb<Record<string, string>>("ceilings")
      .notNull()
      .default(sql`'{}'::jsonb`),
    pricingSpec: pgJsonb<PricingSpec>("pricing_spec")
      .notNull()
      .default(sql`'{}'::jsonb`),
    version: integer("version").notNull().default(1),
    effectiveFrom: pgTimestamptz("effective_from")
      .notNull()
      .default(sql`now()`),
    effectiveTo: pgTimestamptz("effective_to"),
    cancelledAt: pgTimestamptz("cancelled_at"),
    isDedicated: boolean("is_dedicated").notNull().default(false),
    source: text("source").$type<PricingSource>().notNull().default("MANUAL"),
    sourceDigest: text("source_digest").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("price_versions_model_scope_version_uidx")
      .on(t.modelId, t.operation, t.side, t.currency, t.version)
      .where(sql`${t.modelId} IS NOT NULL`),
    uniqueIndex("price_versions_wildcard_scope_version_uidx")
      .on(t.operation, t.side, t.currency, t.version)
      .where(sql`${t.modelId} IS NULL`),
    index("price_versions_active_lookup_idx")
      .on(t.modelId, t.operation, t.side, t.currency, t.effectiveFrom, t.version)
      .where(sql`${t.cancelledAt} IS NULL`),
    index("price_versions_standard_active_idx")
      .on(t.modelId, t.operation, t.side, t.currency, t.effectiveFrom, t.version, t.id)
      .where(sql`${t.cancelledAt} IS NULL AND ${t.isDedicated} = false`),
    check("price_versions_side_check", sql`${t.side} IN ('CUSTOMER', 'SUPPLIER')`),
    check(
      "price_versions_effective_window_check",
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check(
      "price_versions_supplier_not_points_check",
      sql`${t.side} <> 'SUPPLIER' OR ${t.currency} <> 'POINTS'`,
    ),
    check(
      "price_versions_basis_check",
      sql`${t.basis} IN ('PROVIDER_USAGE', 'INPUT_CHARACTERS', 'REQUEST_COMPLETION')`,
    ),
    check("price_versions_rates_check", sql`jsonb_typeof(${t.rates}) = 'object'`),
    check("price_versions_ceilings_check", sql`jsonb_typeof(${t.ceilings}) = 'object'`),
    check("price_versions_pricing_spec_check", sql`jsonb_typeof(${t.pricingSpec}) = 'object'`),
    check("price_versions_version_check", sql`${t.version} >= 1`),
    check("price_versions_source_check", sql`${t.source} IN ('MANUAL', 'SYNC')`),
    check(
      "price_versions_source_digest_check",
      sql`char_length(${t.sourceDigest}) = 64 AND ltrim(${t.sourceDigest}, '0123456789abcdef') = ''`,
    ),
  ],
);

export const pricingModifiers = pgTable(
  "pricing_modifiers",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text("name").notNull(),
    layer: text("layer").$type<ModifierLayer>().notNull(),
    kind: text("kind").$type<ModifierKind>().notNull(),
    stacking: text("stacking").$type<ModifierStacking>().notNull(),
    priority: integer("priority").notNull().default(0),
    enabled: boolean("enabled").notNull().default(true),
    effectiveFrom: pgTimestamptz("effective_from"),
    effectiveTo: pgTimestamptz("effective_to"),
    timeWindows: pgJsonb<TimeWindow[]>("time_windows")
      .notNull()
      .default(sql`'[]'::jsonb`),
    match: pgJsonb<ModifierMatch>("match")
      .notNull()
      .default(sql`'{}'::jsonb`),
    multiplierNumerator: numeric("multiplier_numerator", { precision: 38, scale: 0 }),
    multiplierDenominator: numeric("multiplier_denominator", { precision: 38, scale: 0 }),
    rateCardPriceVersionId: uuid("rate_card_price_version_id").references(() => priceVersions.id, {
      onDelete: "restrict",
    }),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("pricing_modifiers_enabled_priority_idx").on(t.enabled, t.priority, t.id),
    check("pricing_modifiers_layer_check", sql`${t.layer} IN ('PRODUCT', 'COMMERCIAL')`),
    check("pricing_modifiers_kind_check", sql`${t.kind} IN ('MULTIPLIER', 'EXACT_RATE_CARD')`),
    check(
      "pricing_modifiers_stacking_check",
      sql`${t.stacking} IN ('MULTIPLY', 'BEST_FOR_CUSTOMER', 'EXCLUSIVE')`,
    ),
    check(
      "pricing_modifiers_effective_window_check",
      sql`${t.effectiveFrom} IS NULL OR ${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
    check("pricing_modifiers_time_windows_check", sql`jsonb_typeof(${t.timeWindows}) = 'array'`),
    check("pricing_modifiers_match_check", sql`jsonb_typeof(${t.match}) = 'object'`),
    check(
      "pricing_modifiers_payload_check",
      sql`(${t.kind} = 'MULTIPLIER' AND ${t.multiplierNumerator} > 0 AND ${t.multiplierDenominator} > 0 AND ${t.rateCardPriceVersionId} IS NULL) OR (${t.kind} = 'EXACT_RATE_CARD' AND ${t.rateCardPriceVersionId} IS NOT NULL AND ${t.stacking} <> 'BEST_FOR_CUSTOMER' AND ${t.multiplierNumerator} IS NULL AND ${t.multiplierDenominator} IS NULL)`,
    ),
  ],
);

export const orgPricingOverrides = pgTable(
  "org_pricing_overrides",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    modelId: uuid("model_id").references(() => models.id, { onDelete: "cascade" }),
    operation: text("operation").notNull().default("*"),
    overrideKind: text("override_kind").$type<OrgOverrideKind>().notNull(),
    priceVersionId: uuid("price_version_id").references(() => priceVersions.id, {
      onDelete: "restrict",
    }),
    multiplierNumerator: numeric("multiplier_numerator", { precision: 38, scale: 0 }),
    multiplierDenominator: numeric("multiplier_denominator", { precision: 38, scale: 0 }),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("org_pricing_overrides_active_uidx")
      .on(
        t.organizationId,
        sql`coalesce(${t.modelId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        t.operation,
      )
      .where(sql`${t.enabled}`),
    index("org_pricing_overrides_org_idx").on(t.organizationId),
    check(
      "org_pricing_overrides_kind_check",
      sql`${t.overrideKind} IN ('EXACT_PRICE', 'MULTIPLIER')`,
    ),
    check(
      "org_pricing_overrides_payload_check",
      sql`(${t.overrideKind} = 'EXACT_PRICE' AND ${t.modelId} IS NOT NULL AND ${t.priceVersionId} IS NOT NULL AND ${t.multiplierNumerator} IS NULL AND ${t.multiplierDenominator} IS NULL) OR (${t.overrideKind} = 'MULTIPLIER' AND ${t.multiplierNumerator} > 0 AND ${t.multiplierDenominator} > 0 AND ${t.priceVersionId} IS NULL)`,
    ),
  ],
);
