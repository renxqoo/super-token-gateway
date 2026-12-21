import type { SettlementCurrency } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type UsageChargeStatus,
  type WalletGrantSource,
  type WalletTransactionGrantBreakdownItem,
  type WalletTransactionKind,
  pgJsonb,
  pgTimestamptz,
  pgXid8,
} from "./columns.ts";
import { apiKeys, organizations } from "./identity.ts";

export const wallets = pgTable(
  "wallets",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    currency: text("currency").$type<SettlementCurrency>().notNull(),
    cashAtoms: bigint("cash_atoms", { mode: "bigint" }).notNull().default(0n),
    balanceVersion: bigint("balance_version", { mode: "bigint" }).notNull().default(0n),
    frozenDebt: boolean("frozen_debt")
      .notNull()
      .generatedAlwaysAs(sql`cash_atoms < 0`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("wallets_currency_check", sql`${t.currency} IN ('USD', 'POINTS')`),
    check("wallets_balance_version_check", sql`${t.balanceVersion} >= 0`),
  ],
);

export const walletGrants = pgTable(
  "wallet_grants",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    currency: text("currency").$type<SettlementCurrency>().notNull(),
    source: text("source").$type<WalletGrantSource>().notNull(),
    initialAtoms: bigint("initial_atoms", { mode: "bigint" }).notNull(),
    remainingAtoms: bigint("remaining_atoms", { mode: "bigint" }).notNull(),
    expiresAt: pgTimestamptz("expires_at"),
    expiredAt: pgTimestamptz("expired_at"),
    referenceId: text("reference_id"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("wallet_grants_org_active_idx")
      .on(t.organizationId, t.expiresAt, t.createdAt)
      .where(sql`${t.remainingAtoms} > 0`),
    index("wallet_grants_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.remainingAtoms} > 0 AND ${t.expiresAt} IS NOT NULL`),
    check("wallet_grants_currency_check", sql`${t.currency} IN ('USD', 'POINTS')`),
    check(
      "wallet_grants_source_check",
      sql`${t.source} IN ('SIGNUP_BONUS', 'TOPUP_BONUS', 'REDEEM_CODE', 'REFERRAL_REWARD', 'ADMIN_GRANT')`,
    ),
    check("wallet_grants_initial_atoms_check", sql`${t.initialAtoms} > 0`),
    check(
      "wallet_grants_remaining_bounds_check",
      sql`${t.remainingAtoms} >= 0 AND ${t.remainingAtoms} <= ${t.initialAtoms}`,
    ),
  ],
);

export const walletTransactions = pgTable(
  "wallet_transactions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    kind: text("kind").$type<WalletTransactionKind>().notNull(),
    currency: text("currency").$type<SettlementCurrency>().notNull(),
    subDeltaAtoms: bigint("sub_delta_atoms", { mode: "bigint" }).notNull().default(0n),
    grantDeltaAtoms: bigint("grant_delta_atoms", { mode: "bigint" }).notNull().default(0n),
    cashDeltaAtoms: bigint("cash_delta_atoms", { mode: "bigint" }).notNull().default(0n),
    grantBreakdown: pgJsonb<WalletTransactionGrantBreakdownItem[]>("grant_breakdown")
      .notNull()
      .default(sql`'[]'::jsonb`),
    subscriptionId: uuid("subscription_id"),
    referenceType: text("reference_type"),
    referenceId: text("reference_id"),
    balanceVersion: bigint("balance_version", { mode: "bigint" }).notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("wallet_transactions_org_created_idx").on(t.organizationId, t.createdAt),
    index("wallet_transactions_subscription_idx")
      .on(t.subscriptionId)
      .where(sql`${t.subscriptionId} IS NOT NULL`),
    index("wallet_transactions_currency_kind_idx").on(t.currency, t.kind),
    check(
      "wallet_transactions_kind_check",
      sql`${t.kind} IN ('TOPUP', 'USAGE_BATCH', 'CHARGE_REFUND', 'REFUND', 'CHARGEBACK', 'GRANT_CREDIT', 'GRANT_EXPIRE', 'SUBSCRIPTION_GRANT', 'SUBSCRIPTION_RESET', 'SUBSCRIPTION_EXPIRE', 'REDEEM', 'REFERRAL_REWARD', 'REFERRAL_CLAWBACK', 'ADMIN_ADJUST')`,
    ),
    check("wallet_transactions_currency_check", sql`${t.currency} IN ('USD', 'POINTS')`),
    check(
      "wallet_transactions_grant_breakdown_check",
      sql`jsonb_typeof(${t.grantBreakdown}) = 'array'`,
    ),
    check("wallet_transactions_balance_version_check", sql`${t.balanceVersion} >= 0`),
  ],
);

export const apiKeySpendBuckets = pgTable(
  "api_key_spend_buckets",
  {
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    windowKey: text("window_key").notNull(),
    currency: text("currency").$type<SettlementCurrency>().notNull(),
    spentAtoms: bigint("spent_atoms", { mode: "bigint" }).notNull().default(0n),
    spendVersion: bigint("spend_version", { mode: "bigint" }).notNull().default(0n),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    primaryKey({ columns: [t.apiKeyId, t.windowKey] }),
    check("api_key_spend_buckets_currency_check", sql`${t.currency} IN ('USD', 'POINTS')`),
    check("api_key_spend_buckets_spent_atoms_check", sql`${t.spentAtoms} >= 0`),
    check("api_key_spend_buckets_spend_version_check", sql`${t.spendVersion} >= 0`),
  ],
);

export const usageCharges = pgTable(
  "usage_charges",
  {
    id: uuid("id").notNull(),
    requestId: uuid("request_id").notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    commitXid: pgXid8("commit_xid")
      .notNull()
      .default(sql`pg_current_xact_id()`),
    organizationId: uuid("organization_id").notNull(),
    apiKeyId: uuid("api_key_id"),
    modelId: uuid("model_id").notNull(),
    channelId: uuid("channel_id"),
    channelKeyId: uuid("channel_key_id"),
    operation: text("operation").notNull(),
    status: text("status").$type<UsageChargeStatus>().notNull(),
    inputTokens: bigint("input_tokens", { mode: "bigint" }).notNull().default(0n),
    outputTokens: bigint("output_tokens", { mode: "bigint" }).notNull().default(0n),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "bigint" }).notNull().default(0n),
    cacheWrite5mTokens: bigint("cache_write_5m_tokens", { mode: "bigint" }).notNull().default(0n),
    cacheWrite1hTokens: bigint("cache_write_1h_tokens", { mode: "bigint" }).notNull().default(0n),
    reasoningTokens: bigint("reasoning_tokens", { mode: "bigint" }).notNull().default(0n),
    mediaUnits: bigint("media_units", { mode: "bigint" }).notNull().default(0n),
    customerCurrency: text("customer_currency").$type<SettlementCurrency>().notNull(),
    customerCostAtoms: bigint("customer_cost_atoms", { mode: "bigint" }).notNull().default(0n),
    subDeductedAtoms: bigint("sub_deducted_atoms", { mode: "bigint" }).notNull().default(0n),
    grantDeductedAtoms: bigint("grant_deducted_atoms", { mode: "bigint" }).notNull().default(0n),
    cashDeductedAtoms: bigint("cash_deducted_atoms", { mode: "bigint" }).notNull().default(0n),
    refundedAtoms: bigint("refunded_atoms", { mode: "bigint" }).notNull().default(0n),
    supplierCostUsdAtoms: bigint("supplier_cost_usd_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
    fxRateSnapshot: numeric("fx_rate_snapshot", { precision: 20, scale: 6 }),
    latencyMs: integer("latency_ms").notNull().default(0),
    ttftMs: integer("ttft_ms"),
    errorCode: text("error_code"),
  },
  (t) => [
    index("usage_charges_org_created_idx").on(t.organizationId, t.createdAt),
    check("usage_charges_status_check", sql`${t.status} IN ('SETTLED', 'ERROR')`),
    check("usage_charges_currency_check", sql`${t.customerCurrency} IN ('USD', 'POINTS')`),
    check(
      "usage_charges_cost_decomposition_check",
      sql`${t.customerCostAtoms} = ${t.subDeductedAtoms} + ${t.grantDeductedAtoms} + ${t.cashDeductedAtoms}`,
    ),
    check(
      "usage_charges_refunded_bounds_check",
      sql`${t.refundedAtoms} >= 0 AND ${t.refundedAtoms} <= ${t.customerCostAtoms}`,
    ),
  ],
);

export const usageChargesArchivedMonths = pgTable(
  "usage_charges_archived_months",
  {
    monthStart: date("month_start", { mode: "string" }).notNull(),
    currency: text("currency").$type<SettlementCurrency>().notNull(),
    monthEnd: pgTimestamptz("month_end").notNull(),
    chargeRows: bigint("charge_rows", { mode: "bigint" }).notNull(),
    totalCustomerCostAtoms: bigint("total_customer_cost_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
    totalSubDeductedAtoms: bigint("total_sub_deducted_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
    totalGrantDeductedAtoms: bigint("total_grant_deducted_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
    totalCashDeductedAtoms: bigint("total_cash_deducted_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
    totalRefundedAtoms: bigint("total_refunded_atoms", { mode: "bigint" }).notNull().default(0n),
    totalSupplierCostUsdAtoms: bigint("total_supplier_cost_usd_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
    manifestSha256: text("manifest_sha256").notNull(),
    droppedAt: pgTimestamptz("dropped_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    primaryKey({ columns: [t.monthStart, t.currency] }),
    index("usage_charges_archived_months_end_idx").on(t.monthEnd),
    check("usage_charges_archived_months_currency_check", sql`${t.currency} IN ('USD', 'POINTS')`),
    check("usage_charges_archived_months_rows_check", sql`${t.chargeRows} >= 0`),
    check(
      "usage_charges_archived_months_refunded_check",
      sql`${t.totalRefundedAtoms} >= 0 AND ${t.totalRefundedAtoms} <= ${t.totalCustomerCostAtoms}`,
    ),
  ],
);

export const usageDailyRollups = pgTable(
  "usage_daily_rollups",
  {
    day: date("day", { mode: "string" }).notNull(),
    organizationId: uuid("organization_id").notNull(),
    apiKeyId: uuid("api_key_id")
      .notNull()
      .default(sql`'00000000-0000-0000-0000-000000000000'::uuid`),
    modelId: uuid("model_id").notNull(),
    channelId: uuid("channel_id")
      .notNull()
      .default(sql`'00000000-0000-0000-0000-000000000000'::uuid`),
    customerCurrency: text("customer_currency").$type<SettlementCurrency>().notNull(),
    requestCount: bigint("request_count", { mode: "bigint" }).notNull().default(0n),
    errorCount: bigint("error_count", { mode: "bigint" }).notNull().default(0n),
    inputTokens: bigint("input_tokens", { mode: "bigint" }).notNull().default(0n),
    outputTokens: bigint("output_tokens", { mode: "bigint" }).notNull().default(0n),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "bigint" }).notNull().default(0n),
    reasoningTokens: bigint("reasoning_tokens", { mode: "bigint" }).notNull().default(0n),
    customerCostAtoms: bigint("customer_cost_atoms", { mode: "bigint" }).notNull().default(0n),
    refundedAtoms: bigint("refunded_atoms", { mode: "bigint" }).notNull().default(0n),
    supplierCostUsdAtoms: bigint("supplier_cost_usd_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.organizationId, t.apiKeyId, t.modelId, t.channelId] }),
    index("usage_daily_rollups_channel_day_idx").on(t.channelId, t.day),
    index("usage_daily_rollups_org_day_idx").on(t.organizationId, t.day),
    check("usage_daily_rollups_currency_check", sql`${t.customerCurrency} IN ('USD', 'POINTS')`),
  ],
);
