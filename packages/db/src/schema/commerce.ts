import type { SettlementCurrency } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { walletGrants } from "./billing.ts";
import {
  type FiatCurrency,
  type InvoiceStatus,
  type PaymentOrderKind,
  type PaymentOrderStatus,
  type PaymentProvider,
  type PaymentRefundKind,
  type PaymentRefundStatus,
  type PlanBillingCycle,
  type PlanResetInterval,
  type ReferralTriggerType,
  type SubscriptionStatus,
  pgJsonb,
  pgTimestamptz,
} from "./columns.ts";
import { currencies, fxRateVersions } from "./currencies.ts";
import { organizations } from "./identity.ts";

export const plans = pgTable(
  "plans",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    billingCycle: text("billing_cycle").$type<PlanBillingCycle>().notNull(),
    priceFiatCents: integer("price_fiat_cents").notNull(),
    priceFiatCurrency: text("price_fiat_currency")
      .$type<FiatCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    allowanceAtoms: bigint("allowance_atoms", { mode: "bigint" }).notNull(),
    resetInterval: text("reset_interval").$type<PlanResetInterval>().notNull(),
    stripePriceId: text("stripe_price_id"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("plans_billing_cycle_check", sql`${t.billingCycle} IN ('MONTHLY', 'YEARLY')`),
    check("plans_price_fiat_cents_check", sql`${t.priceFiatCents} >= 0`),
    check("plans_allowance_atoms_check", sql`${t.allowanceAtoms} > 0`),
    check("plans_reset_interval_check", sql`${t.resetInterval} IN ('DAILY', 'MONTHLY')`),
  ],
);

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "restrict" }),
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    status: text("status").$type<SubscriptionStatus>().notNull(),
    allowanceAtoms: bigint("allowance_atoms", { mode: "bigint" }).notNull(),
    remainingAtoms: bigint("remaining_atoms", { mode: "bigint" }).notNull(),
    periodStart: pgTimestamptz("period_start").notNull(),
    periodEnd: pgTimestamptz("period_end").notNull(),
    nextAllowanceResetAt: pgTimestamptz("next_allowance_reset_at").notNull(),
    externalSubscriptionId: text("external_subscription_id").unique(),
    updatedAt: pgTimestamptz("updated_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("subscriptions_org_active_uidx")
      .on(t.organizationId)
      .where(sql`${t.status} = 'ACTIVE'`),
    index("subscriptions_reset_idx")
      .on(t.nextAllowanceResetAt)
      .where(sql`${t.status} = 'ACTIVE'`),
    index("subscriptions_expiry_idx")
      .on(t.periodEnd)
      .where(sql`${t.status} = 'ACTIVE'`),
    check(
      "subscriptions_status_check",
      sql`${t.status} IN ('ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED')`,
    ),
    check("subscriptions_allowance_atoms_check", sql`${t.allowanceAtoms} > 0`),
    check(
      "subscriptions_remaining_bounds_check",
      sql`${t.remainingAtoms} >= 0 AND ${t.remainingAtoms} <= ${t.allowanceAtoms}`,
    ),
    check("subscriptions_period_check", sql`${t.periodEnd} > ${t.periodStart}`),
  ],
);

export const paymentOrders = pgTable(
  "payment_orders",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    kind: text("kind").$type<PaymentOrderKind>().notNull(),
    planId: uuid("plan_id").references(() => plans.id, { onDelete: "restrict" }),
    provider: text("provider").$type<PaymentProvider>().notNull(),
    externalId: text("external_id"),
    fiatCurrency: text("fiat_currency")
      .$type<FiatCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    fiatAmountCents: integer("fiat_amount_cents").notNull(),
    creditCurrency: text("credit_currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    creditAtoms: bigint("credit_atoms", { mode: "bigint" }).notNull(),
    bonusAtoms: bigint("bonus_atoms", { mode: "bigint" }).notNull().default(0n),
    refundedFiatCents: integer("refunded_fiat_cents").notNull().default(0),
    refundedCreditAtoms: bigint("refunded_credit_atoms", { mode: "bigint" }).notNull().default(0n),
    fxRateVersionId: uuid("fx_rate_version_id").references(() => fxRateVersions.id, {
      onDelete: "restrict",
    }),
    fxRateSnapshot: text("fx_rate_snapshot"),
    status: text("status").$type<PaymentOrderStatus>().notNull().default("PENDING"),
    checkoutUrl: text("checkout_url"),
    paidAt: pgTimestamptz("paid_at"),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex("payment_orders_provider_external_uidx")
      .on(t.provider, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index("payment_orders_org_created_idx").on(t.organizationId, t.createdAt),
    check("payment_orders_kind_check", sql`${t.kind} IN ('TOPUP', 'SUBSCRIPTION')`),
    check(
      "payment_orders_subscription_plan_check",
      sql`${t.kind} <> 'SUBSCRIPTION' OR ${t.planId} IS NOT NULL`,
    ),
    check(
      "payment_orders_provider_check",
      sql`${t.provider} IN ('stripe', 'alipay', 'wechat', 'epay')`,
    ),
    check("payment_orders_fiat_amount_check", sql`${t.fiatAmountCents} > 0`),
    check("payment_orders_credit_atoms_check", sql`${t.creditAtoms} >= 0`),
    check("payment_orders_bonus_atoms_check", sql`${t.bonusAtoms} >= 0`),
    check(
      "payment_orders_refunded_fiat_check",
      sql`${t.refundedFiatCents} >= 0 AND ${t.refundedFiatCents} <= ${t.fiatAmountCents}`,
    ),
    check(
      "payment_orders_refunded_credit_check",
      sql`${t.refundedCreditAtoms} >= 0 AND ${t.refundedCreditAtoms} <= ${t.creditAtoms}`,
    ),
    check(
      "payment_orders_status_check",
      sql`${t.status} IN ('PENDING', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK', 'FAILED', 'EXPIRED')`,
    ),
  ],
);

export const paymentRefunds = pgTable(
  "payment_refunds",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    paymentOrderId: uuid("payment_order_id")
      .notNull()
      .references(() => paymentOrders.id, { onDelete: "restrict" }),
    provider: text("provider").$type<PaymentProvider>().notNull(),
    externalRefundId: text("external_refund_id").notNull(),
    kind: text("kind").$type<PaymentRefundKind>().notNull(),
    fiatCents: integer("fiat_cents").notNull(),
    creditAtoms: bigint("credit_atoms", { mode: "bigint" }).notNull(),
    bonusClawbackAtoms: bigint("bonus_clawback_atoms", { mode: "bigint" }).notNull().default(0n),
    status: text("status").$type<PaymentRefundStatus>().notNull(),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    unique("payment_refunds_provider_external_uidx").on(t.provider, t.externalRefundId),
    index("payment_refunds_order_idx").on(t.paymentOrderId),
    check(
      "payment_refunds_provider_check",
      sql`${t.provider} IN ('stripe', 'alipay', 'wechat', 'epay')`,
    ),
    check("payment_refunds_kind_check", sql`${t.kind} IN ('REFUND', 'CHARGEBACK')`),
    check("payment_refunds_fiat_cents_check", sql`${t.fiatCents} > 0`),
    check("payment_refunds_credit_atoms_check", sql`${t.creditAtoms} >= 0`),
    check("payment_refunds_bonus_clawback_check", sql`${t.bonusClawbackAtoms} >= 0`),
    check("payment_refunds_status_check", sql`${t.status} IN ('PENDING', 'SUCCEEDED', 'FAILED')`),
  ],
);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    paymentOrderId: uuid("payment_order_id")
      .notNull()
      .unique()
      .references(() => paymentOrders.id, { onDelete: "restrict" }),
    invoiceNumber: text("invoice_number").notNull().unique(),
    currency: text("currency")
      .$type<FiatCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    amountCents: integer("amount_cents").notNull(),
    status: text("status").$type<InvoiceStatus>().notNull().default("ISSUED"),
    billingProfile: pgJsonb<Record<string, unknown>>("billing_profile")
      .notNull()
      .default(sql`'{}'::jsonb`),
    externalPdfUrl: text("external_pdf_url"),
    issuedAt: pgTimestamptz("issued_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    index("invoices_org_issued_idx").on(t.organizationId, t.issuedAt),
    check("invoices_amount_cents_check", sql`${t.amountCents} >= 0`),
    check("invoices_status_check", sql`${t.status} IN ('ISSUED', 'VOID')`),
    check("invoices_billing_profile_check", sql`jsonb_typeof(${t.billingProfile}) = 'object'`),
  ],
);

export const redeemCodes = pgTable(
  "redeem_codes",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    codeHash: text("code_hash").notNull().unique(),
    codePrefix: text("code_prefix").notNull(),
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    grantAtoms: bigint("grant_atoms", { mode: "bigint" }).notNull(),
    expiresAt: pgTimestamptz("expires_at"),
    maxUses: integer("max_uses").notNull().default(1),
    usedCount: integer("used_count").notNull().default(0),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    check("redeem_codes_grant_atoms_check", sql`${t.grantAtoms} > 0`),
    check("redeem_codes_max_uses_check", sql`${t.maxUses} >= 1`),
    check(
      "redeem_codes_used_count_check",
      sql`${t.usedCount} >= 0 AND ${t.usedCount} <= ${t.maxUses}`,
    ),
  ],
);

export const redeemCodeClaims = pgTable(
  "redeem_code_claims",
  {
    codeId: uuid("code_id")
      .notNull()
      .references(() => redeemCodes.id, { onDelete: "restrict" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    walletGrantId: uuid("wallet_grant_id")
      .notNull()
      .references(() => walletGrants.id, { onDelete: "restrict" }),
    claimedAt: pgTimestamptz("claimed_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    primaryKey({ columns: [t.codeId, t.organizationId] }),
    index("redeem_code_claims_org_idx").on(t.organizationId),
  ],
);

export const referralRewards = pgTable(
  "referral_rewards",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    referrerOrgId: uuid("referrer_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    refereeOrgId: uuid("referee_org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    triggerType: text("trigger_type").$type<ReferralTriggerType>().notNull(),
    triggerId: text("trigger_id").notNull(),
    currency: text("currency")
      .$type<SettlementCurrency>()
      .notNull()
      .references(() => currencies.code, { onDelete: "restrict" }),
    rewardAtoms: bigint("reward_atoms", { mode: "bigint" }).notNull(),
    clawedBackAtoms: bigint("clawed_back_atoms", { mode: "bigint" }).notNull().default(0n),
    walletGrantId: uuid("wallet_grant_id")
      .notNull()
      .references(() => walletGrants.id, { onDelete: "restrict" }),
    createdAt: pgTimestamptz("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    unique("referral_rewards_trigger_uidx").on(t.triggerType, t.triggerId),
    index("referral_rewards_referrer_created_idx").on(t.referrerOrgId, t.createdAt),
    index("referral_rewards_referee_idx").on(t.refereeOrgId),
    check(
      "referral_rewards_trigger_type_check",
      sql`${t.triggerType} IN ('FIRST_TOPUP', 'TOPUP', 'USAGE')`,
    ),
    check("referral_rewards_reward_atoms_check", sql`${t.rewardAtoms} > 0`),
    check(
      "referral_rewards_clawed_back_check",
      sql`${t.clawedBackAtoms} >= 0 AND ${t.clawedBackAtoms} <= ${t.rewardAtoms}`,
    ),
    check("referral_rewards_not_self_check", sql`${t.referrerOrgId} <> ${t.refereeOrgId}`),
  ],
);
