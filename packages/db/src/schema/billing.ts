import type { CurrencyCode, SettlementCurrency } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { channelKeys, channels } from "./catalog.ts";
import {
  type AsyncTaskFailureCategory,
  type AsyncTaskOperation,
  type AsyncTaskRefundEligibility,
  type AsyncTaskStatus,
  type InferenceLogAttempt,
  type PricingSnapshotSummary,
  type UsageChargeStatus,
  type WalletGrantSource,
  type WalletTransactionGrantBreakdownItem,
  type WalletTransactionKind,
  pgBytea,
  pgJsonb,
  pgTimestamptz,
  pgXid8,
} from "./columns.ts";
import { subscriptions } from "./commerce.ts";
import { currencies } from "./currencies.ts";
import { apiKeys, organizations } from "./identity.ts";

export const wallets = pgTable(
  "wallets",
  {
    organizationId: uuid("organization_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    cashAtoms: bigint("cash_atoms", { mode: "bigint" }).notNull().default(0n),
    balanceVersion: bigint("balance_version", { mode: "bigint" }).notNull().default(0n),
    frozenDebt: boolean("frozen_debt")
      .notNull()
      .generatedAlwaysAs(sql`cash_atoms < 0`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [check("wallets_balance_version_check", sql`${t.balanceVersion} >= 0`)],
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
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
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
    idempotencyKey: text("idempotency_key").notNull(),
    kind: text("kind").$type<WalletTransactionKind>().notNull(),
    currency: text("currency").$type<SettlementCurrency>().notNull(),
    subDeltaAtoms: bigint("sub_delta_atoms", { mode: "bigint" }).notNull().default(0n),
    grantDeltaAtoms: bigint("grant_delta_atoms", { mode: "bigint" }).notNull().default(0n),
    cashDeltaAtoms: bigint("cash_delta_atoms", { mode: "bigint" }).notNull().default(0n),
    grantBreakdown: pgJsonb<WalletTransactionGrantBreakdownItem[]>("grant_breakdown")
      .notNull()
      .default(sql`'[]'::jsonb`),
    subscriptionId: uuid("subscription_id").references((): AnyPgColumn => subscriptions.id, {
      onDelete: "restrict",
    }),
    referenceType: text("reference_type"),
    referenceId: text("reference_id"),
    batchCount: integer("batch_count").notNull().default(1),
    batchRequestIds: text("batch_request_ids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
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
    uniqueIndex("wallet_transactions_idempotency_non_usage_uq")
      .on(t.idempotencyKey)
      .where(sql`${t.kind} <> 'USAGE_BATCH'`),
    index("wallet_transactions_currency_kind_non_usage_idx")
      .on(t.currency, t.kind)
      .where(sql`${t.kind} <> 'USAGE_BATCH'`),
    uniqueIndex("wallet_transactions_usage_bucket_uq")
      .on(t.organizationId, t.idempotencyKey)
      .where(sql`${t.kind} = 'USAGE_BATCH'`),
    check(
      "wallet_transactions_kind_check",
      sql`${t.kind} IN ('TOPUP', 'USAGE_BATCH', 'CHARGE_REFUND', 'REFUND', 'CHARGEBACK', 'GRANT_CREDIT', 'GRANT_EXPIRE', 'SUBSCRIPTION_GRANT', 'SUBSCRIPTION_RESET', 'SUBSCRIPTION_EXPIRE', 'REDEEM', 'REFERRAL_REWARD', 'REFERRAL_CLAWBACK', 'ADMIN_ADJUST')`,
    ),
    check(
      "wallet_transactions_grant_breakdown_check",
      sql`jsonb_typeof(${t.grantBreakdown}) = 'array'`,
    ),
    check("wallet_transactions_currency_check", sql`${t.currency} ~ '^[A-Z][A-Z0-9_]{1,15}$'`),
    check("wallet_transactions_balance_version_check", sql`${t.balanceVersion} >= 0`),
    check("wallet_transactions_batch_count_check", sql`${t.batchCount} >= 1`),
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
    check("api_key_spend_buckets_currency_check", sql`${t.currency} ~ '^[A-Z][A-Z0-9_]{1,15}$'`),
    check("api_key_spend_buckets_spent_atoms_check", sql`${t.spentAtoms} >= 0`),
    check("api_key_spend_buckets_spend_version_check", sql`${t.spendVersion} >= 0`),
  ],
);

export const pricingSnapshots = pgTable(
  "pricing_snapshots",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    digest: pgBytea("digest").notNull().unique(),
    snapshot: pgJsonb<PricingSnapshotSummary>("snapshot").notNull(),
  },
  (t) => [check("pricing_snapshots_snapshot_check", sql`jsonb_typeof(${t.snapshot}) = 'object'`)],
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
    supplierCurrency: text("supplier_currency").$type<CurrencyCode>().notNull().default("USD"),
    supplierCostAtoms: bigint("supplier_cost_atoms", { mode: "bigint" }).notNull().default(0n),
    supplierCostUsdAtoms: bigint("supplier_cost_usd_atoms", { mode: "bigint" })
      .notNull()
      .default(0n),
    subsidyAtoms: bigint("subsidy_atoms", { mode: "bigint" }).notNull().default(0n),
    fxRateSnapshot: numeric("fx_rate_snapshot", { precision: 20, scale: 6 }),
    pricingSnapshot: pgJsonb<PricingSnapshotSummary>("pricing_snapshot"),
    pricingSnapshotId: integer("pricing_snapshot_id").references(() => pricingSnapshots.id),
    memberUserId: uuid("member_user_id"),
    responseId: text("response_id"),
    latencyMs: integer("latency_ms").notNull().default(0),
    ttftMs: integer("ttft_ms"),
    errorCode: text("error_code"),
  },
  (t) => [
    index("usage_charges_org_created_idx").on(t.organizationId, t.createdAt),
    index("usage_charges_commit_xid_brin_idx")
      .using("brin", sql`public.xid8_to_int8(${t.commitXid})`)
      .with({ pages_per_range: 16, autosummarize: "on" }),
    index("usage_charges_created_at_brin_idx")
      .using("brin", t.createdAt)
      .with({ pages_per_range: 32, autosummarize: "on" }),
    check("usage_charges_status_check", sql`${t.status} IN ('SETTLED', 'ERROR')`),
    check("usage_charges_input_tokens_check", sql`${t.inputTokens} >= 0`),
    check("usage_charges_output_tokens_check", sql`${t.outputTokens} >= 0`),
    check("usage_charges_cache_read_tokens_check", sql`${t.cacheReadTokens} >= 0`),
    check("usage_charges_cache_write_5m_tokens_check", sql`${t.cacheWrite5mTokens} >= 0`),
    check("usage_charges_cache_write_1h_tokens_check", sql`${t.cacheWrite1hTokens} >= 0`),
    check("usage_charges_reasoning_tokens_check", sql`${t.reasoningTokens} >= 0`),
    check("usage_charges_media_units_check", sql`${t.mediaUnits} >= 0`),
    check("usage_charges_currency_check", sql`${t.customerCurrency} ~ '^[A-Z][A-Z0-9_]{1,15}$'`),
    check(
      "usage_charges_supplier_currency_check",
      sql`${t.supplierCurrency} ~ '^[A-Z][A-Z0-9_]{1,15}$'`,
    ),
    check("usage_charges_customer_cost_check", sql`${t.customerCostAtoms} >= 0`),
    check("usage_charges_sub_deducted_check", sql`${t.subDeductedAtoms} >= 0`),
    check("usage_charges_grant_deducted_check", sql`${t.grantDeductedAtoms} >= 0`),
    check("usage_charges_cash_deducted_check", sql`${t.cashDeductedAtoms} >= 0`),
    check(
      "usage_charges_cost_decomposition_check",
      sql`${t.customerCostAtoms} = ${t.subDeductedAtoms} + ${t.grantDeductedAtoms} + ${t.cashDeductedAtoms}`,
    ),
    check(
      "usage_charges_refunded_bounds_check",
      sql`${t.refundedAtoms} >= 0 AND ${t.refundedAtoms} <= ${t.customerCostAtoms}`,
    ),
    check("usage_charges_supplier_cost_check", sql`${t.supplierCostUsdAtoms} >= 0`),
    check("usage_charges_supplier_cost_atoms_check", sql`${t.supplierCostAtoms} >= 0`),
    check("usage_charges_subsidy_atoms_check", sql`${t.subsidyAtoms} >= 0`),
    check(
      "usage_charges_pricing_snapshot_check",
      sql`${t.pricingSnapshot} IS NULL OR jsonb_typeof(${t.pricingSnapshot}) = 'object'`,
    ),
    check("usage_charges_latency_ms_check", sql`${t.latencyMs} >= 0`),
    check("usage_charges_ttft_ms_check", sql`${t.ttftMs} IS NULL OR ${t.ttftMs} >= 0`),
  ],
);

export const usageChargesArchivedMonths = pgTable(
  "usage_charges_archived_months",
  {
    monthStart: date("month_start", { mode: "string" }).notNull(),
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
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
    check(
      "usage_charges_archived_months_month_start_check",
      sql`${t.monthStart} = date_trunc('month', ${t.monthStart}::timestamp)::date`,
    ),
    check(
      "usage_charges_archived_months_month_end_check",
      sql`${t.monthEnd} = ((${t.monthStart} + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC'`,
    ),
    check("usage_charges_archived_months_rows_check", sql`${t.chargeRows} >= 0`),
    check(
      "usage_charges_archived_months_cost_check",
      sql`${t.totalCustomerCostAtoms} >= 0 AND ${t.totalSubDeductedAtoms} >= 0 AND ${t.totalGrantDeductedAtoms} >= 0 AND ${t.totalCashDeductedAtoms} >= 0 AND ${t.totalCustomerCostAtoms} = ${t.totalSubDeductedAtoms} + ${t.totalGrantDeductedAtoms} + ${t.totalCashDeductedAtoms}`,
    ),
    check(
      "usage_charges_archived_months_refunded_check",
      sql`${t.totalRefundedAtoms} >= 0 AND ${t.totalRefundedAtoms} <= ${t.totalCustomerCostAtoms}`,
    ),
    check(
      "usage_charges_archived_months_supplier_cost_check",
      sql`${t.totalSupplierCostUsdAtoms} >= 0`,
    ),
    check(
      "usage_charges_archived_months_sha256_check",
      sql`char_length(${t.manifestSha256}) = 64 AND ltrim(${t.manifestSha256}, '0123456789abcdef') = ''`,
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
    customerCurrency: text("customer_currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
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
    subsidyAtoms: bigint("subsidy_atoms", { mode: "bigint" }).notNull().default(0n),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.organizationId, t.apiKeyId, t.modelId, t.channelId] }),
    index("usage_daily_rollups_channel_day_idx").on(t.channelId, t.day),
    index("usage_daily_rollups_org_day_idx").on(t.organizationId, t.day),
    check("usage_daily_rollups_request_count_check", sql`${t.requestCount} >= 0`),
    check("usage_daily_rollups_error_count_check", sql`${t.errorCount} >= 0`),
    check("usage_daily_rollups_input_tokens_check", sql`${t.inputTokens} >= 0`),
    check("usage_daily_rollups_output_tokens_check", sql`${t.outputTokens} >= 0`),
    check("usage_daily_rollups_cache_read_tokens_check", sql`${t.cacheReadTokens} >= 0`),
    check("usage_daily_rollups_reasoning_tokens_check", sql`${t.reasoningTokens} >= 0`),
    check("usage_daily_rollups_customer_cost_check", sql`${t.customerCostAtoms} >= 0`),
    check("usage_daily_rollups_refunded_atoms_check", sql`${t.refundedAtoms} >= 0`),
    check("usage_daily_rollups_supplier_cost_check", sql`${t.supplierCostUsdAtoms} >= 0`),
    check("usage_daily_rollups_subsidy_atoms_check", sql`${t.subsidyAtoms} >= 0`),
  ],
);

export const inferenceRequestLogs = pgTable(
  "inference_request_logs",
  {
    requestId: uuid("request_id").notNull(),
    startedAt: pgTimestamptz("started_at")
      .notNull()
      .default(sql`now()`),
    chargeId: uuid("charge_id"),
    organizationId: uuid("organization_id"),
    apiKeyId: uuid("api_key_id"),
    operation: text("operation").notNull(),
    modelPublicId: text("model_public_id").notNull(),
    channelId: uuid("channel_id"),
    httpStatus: integer("http_status").notNull(),
    durationMs: integer("duration_ms").notNull().default(0),
    ttftMs: integer("ttft_ms"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    responseId: text("response_id"),
    appReferer: text("app_referer"),
    appTitle: text("app_title"),
    tags: text("tags")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    attempts: pgJsonb<InferenceLogAttempt[]>("attempts")
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  (t) => [
    index("inference_request_logs_org_started_idx").on(t.organizationId, t.startedAt),
    index("inference_request_logs_request_id_idx").on(t.requestId),
    index("inference_request_logs_started_idx").on(t.startedAt),
    check(
      "inference_request_logs_http_status_check",
      sql`${t.httpStatus} >= 100 AND ${t.httpStatus} <= 599`,
    ),
    check("inference_request_logs_duration_check", sql`${t.durationMs} >= 0`),
    check("inference_request_logs_ttft_check", sql`${t.ttftMs} IS NULL OR ${t.ttftMs} >= 0`),
    check("inference_request_logs_attempts_check", sql`jsonb_typeof(${t.attempts}) = 'array'`),
  ],
);

export const asyncTasks = pgTable(
  "async_tasks",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    requestId: uuid("request_id").notNull().unique(),
    chargeId: uuid("charge_id"),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    channelId: uuid("channel_id").references(() => channels.id, { onDelete: "set null" }),
    channelKeyId: uuid("channel_key_id").references(() => channelKeys.id, {
      onDelete: "set null",
    }),
    modelPublicId: text("model_public_id").notNull(),
    operation: text("operation").$type<AsyncTaskOperation>().notNull(),
    upstreamTaskId: text("upstream_task_id"),
    status: text("status").$type<AsyncTaskStatus>().notNull().default("QUEUED"),
    userCancelled: boolean("user_cancelled").notNull().default(false),
    upstreamBilled: boolean("upstream_billed").notNull().default(false),
    failureCategory: text("failure_category").$type<AsyncTaskFailureCategory>(),
    refundEligibility: text("refund_eligibility")
      .$type<AsyncTaskRefundEligibility>()
      .notNull()
      .default("PENDING"),
    refundTxId: uuid("refund_tx_id").references(() => walletTransactions.id, {
      onDelete: "set null",
    }),
    resultJson: pgJsonb<Record<string, unknown>>("result_json"),
    requestPricingContext: pgJsonb<Record<string, unknown>>("request_pricing_context"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
    completedAt: pgTimestamptz("completed_at"),
  },
  (t) => [
    index("async_tasks_org_created_idx").on(t.organizationId, t.createdAt),
    index("async_tasks_active_poll_idx")
      .on(t.status, t.updatedAt)
      .where(sql`${t.status} IN ('QUEUED', 'PROCESSING')`),
    index("async_tasks_manual_review_idx")
      .on(t.refundEligibility, t.createdAt)
      .where(sql`${t.refundEligibility} = 'MANUAL_REVIEW'`),
    check("async_tasks_operation_check", sql`${t.operation} IN ('videos', 'batches')`),
    check(
      "async_tasks_status_check",
      sql`${t.status} IN ('QUEUED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED')`,
    ),
    check(
      "async_tasks_failure_category_check",
      sql`${t.failureCategory} IS NULL OR ${t.failureCategory} IN ('UPSTREAM_SYSTEM', 'TIMEOUT', 'USER_CANCELLED', 'CONTENT_POLICY', 'INVALID_INPUT', 'UPSTREAM_BILLED', 'UNKNOWN')`,
    ),
    check(
      "async_tasks_refund_eligibility_check",
      sql`${t.refundEligibility} IN ('PENDING', 'AUTO_REFUNDED', 'DENIED_USER_CANCELLED', 'DENIED_POLICY_OR_CLIENT', 'DENIED_UPSTREAM_BILLED', 'DENIED_ABUSE_LIMIT', 'MANUAL_REVIEW', 'NOT_APPLICABLE')`,
    ),
    check(
      "async_tasks_result_json_check",
      sql`${t.resultJson} IS NULL OR jsonb_typeof(${t.resultJson}) = 'object'`,
    ),
    check(
      "async_tasks_request_pricing_context_check",
      sql`${t.requestPricingContext} IS NULL OR jsonb_typeof(${t.requestPricingContext}) = 'object'`,
    ),
  ],
);
