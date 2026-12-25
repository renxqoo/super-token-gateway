import type { CurrencyCode } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  numeric,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { type CurrencyKind, pgTimestamptz } from "./columns.ts";

export const currencies = pgTable(
  "currencies",
  {
    code: text("code").$type<CurrencyCode>().primaryKey(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    decimals: smallint("decimals").notNull(),
    minorDigits: smallint("minor_digits").notNull().default(2),
    kind: text("kind").$type<CurrencyKind>().notNull(),
    settlementEnabled: boolean("settlement_enabled").notNull().default(true),
    fiatPaymentEnabled: boolean("fiat_payment_enabled").notNull().default(false),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("currencies_code_check", sql`${t.code} ~ '^[A-Z]{3,8}$'`),
    check("currencies_decimals_check", sql`${t.decimals} BETWEEN 0 AND 9`),
    check("currencies_minor_digits_check", sql`${t.minorDigits} BETWEEN 0 AND 4`),
    check("currencies_minor_digits_le_decimals_check", sql`${t.minorDigits} <= ${t.decimals}`),
    check("currencies_kind_check", sql`${t.kind} IN ('FIAT', 'VIRTUAL')`),
    check(
      "currencies_virtual_payment_check",
      sql`${t.kind} <> 'VIRTUAL' OR NOT ${t.fiatPaymentEnabled}`,
    ),
  ],
);

export const fxRateVersions = pgTable(
  "fx_rate_versions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    baseCurrency: text("base_currency")
      .$type<CurrencyCode>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    quoteCurrency: text("quote_currency")
      .$type<CurrencyCode>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    rateNumerator: numeric("rate_numerator", { precision: 38, scale: 0 }).notNull(),
    rateDenominator: numeric("rate_denominator", { precision: 38, scale: 0 }).notNull(),
    effectiveFrom: pgTimestamptz("effective_from")
      .notNull()
      .default(sql`now()`),
    effectiveTo: pgTimestamptz("effective_to"),
    cancelledAt: pgTimestamptz("cancelled_at"),
    sourceDigest: text("source_digest").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("fx_rate_versions_active_pair_from_uidx")
      .on(t.baseCurrency, t.quoteCurrency, t.effectiveFrom)
      .where(sql`${t.cancelledAt} IS NULL`),
    index("fx_rate_versions_quote_effective_idx")
      .on(t.quoteCurrency, t.baseCurrency, t.effectiveFrom)
      .where(sql`${t.cancelledAt} IS NULL`),
    check("fx_rate_versions_pair_diff_check", sql`${t.baseCurrency} <> ${t.quoteCurrency}`),
    check("fx_rate_versions_base_not_points_check", sql`${t.baseCurrency} <> 'POINTS'`),
    check("fx_rate_versions_rate_numerator_check", sql`${t.rateNumerator} > 0`),
    check("fx_rate_versions_rate_denominator_check", sql`${t.rateDenominator} > 0`),
    check(
      "fx_rate_versions_effective_window_check",
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`,
    ),
  ],
);
