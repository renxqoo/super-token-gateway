import { z } from "zod";
import {
  atomsSchema,
  fiatCurrencySchema,
  positiveAtomsSchema,
  settlementCurrencySchema,
} from "./billing.ts";
import { boundedCheckoutUrlSchema, boundedHttpUrlSchema } from "./url.ts";

export const planBillingCycleSchema = z.enum(["MONTHLY", "YEARLY"]);
export const planResetIntervalSchema = z.enum(["DAILY", "MONTHLY"]);
export const subscriptionStatusSchema = z.enum(["ACTIVE", "PAST_DUE", "CANCELLED", "EXPIRED"]);
export const paymentOrderKindSchema = z.enum(["TOPUP", "SUBSCRIPTION"]);
export const paymentProviderSchema = z.enum(["stripe", "alipay", "wechat", "epay"]);
export const paymentOrderStatusSchema = z.enum([
  "PENDING",
  "PAID",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
  "CHARGEBACK",
  "FAILED",
  "EXPIRED",
]);
export const paymentRefundKindSchema = z.enum(["REFUND", "CHARGEBACK"]);
export const paymentRefundStatusSchema = z.enum(["PENDING", "SUCCEEDED", "FAILED"]);
export const invoiceStatusSchema = z.enum(["ISSUED", "VOID"]);
export const referralTriggerTypeSchema = z.enum(["FIRST_TOPUP", "TOPUP", "USAGE"]);

export const createPlanInputSchema = z
  .object({
    code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/),
    name: z.string().trim().min(1).max(120),
    currency: settlementCurrencySchema,
    billing_cycle: planBillingCycleSchema,
    price_fiat_cents: z.number().int().min(0).max(1_000_000_000),
    price_fiat_currency: fiatCurrencySchema,
    allowance_atoms: positiveAtomsSchema,
    reset_interval: planResetIntervalSchema,
    stripe_price_id: z.string().trim().min(1).max(128).nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .strict();

export type CreatePlanInput = z.infer<typeof createPlanInputSchema>;

export const updatePlanInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    price_fiat_cents: z.number().int().min(0).max(1_000_000_000).optional(),
    allowance_atoms: positiveAtomsSchema.optional(),
    reset_interval: planResetIntervalSchema.optional(),
    stripe_price_id: z.string().trim().min(1).max(128).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const planSchema = z
  .object({
    id: z.uuid(),
    code: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    currency: settlementCurrencySchema,
    billing_cycle: planBillingCycleSchema,
    price_fiat_cents: z.number().int().min(0),
    price_fiat_currency: fiatCurrencySchema,
    allowance_atoms: positiveAtomsSchema,
    reset_interval: planResetIntervalSchema,
    stripe_price_id: z.string().nullable(),
    enabled: z.boolean(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type PlanView = z.infer<typeof planSchema>;

export const createSubscriptionCheckoutInputSchema = z
  .object({
    plan_id: z.uuid(),
    provider: paymentProviderSchema,
    return_url: boundedHttpUrlSchema(1024).optional(),
    cancel_url: boundedHttpUrlSchema(1024).optional(),
  })
  .strict();

export const subscriptionSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    plan_id: z.uuid(),
    currency: settlementCurrencySchema,
    status: subscriptionStatusSchema,
    allowance_atoms: positiveAtomsSchema,
    remaining_atoms: atomsSchema,
    period_start: z.iso.datetime({ offset: true }),
    period_end: z.iso.datetime({ offset: true }),
    next_allowance_reset_at: z.iso.datetime({ offset: true }),
    external_subscription_id: z.string().nullable(),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict()
  .refine((sub) => BigInt(sub.remaining_atoms) <= BigInt(sub.allowance_atoms), {
    path: ["remaining_atoms"],
    message: "remaining_atoms cannot exceed allowance_atoms",
  });

export type SubscriptionView = z.infer<typeof subscriptionSchema>;

export const cancelSubscriptionInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type CancelSubscriptionInput = z.infer<typeof cancelSubscriptionInputSchema>;

export const createTopupOrderInputSchema = z
  .object({
    provider: paymentProviderSchema,
    fiat_currency: fiatCurrencySchema,
    fiat_amount_cents: z.number().int().min(1).max(1_000_000_000),
    return_url: boundedHttpUrlSchema(1024).optional(),
    cancel_url: boundedHttpUrlSchema(1024).optional(),
  })
  .strict();

export type CreateTopupOrderInput = z.infer<typeof createTopupOrderInputSchema>;

export const paymentOrderSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    kind: paymentOrderKindSchema,
    plan_id: z.uuid().nullable(),
    provider: paymentProviderSchema,
    external_id: z.string().nullable(),
    fiat_currency: fiatCurrencySchema,
    fiat_amount_cents: z.number().int().min(1),
    credit_currency: settlementCurrencySchema,
    credit_atoms: atomsSchema,
    bonus_atoms: atomsSchema,
    fx_rate_version_id: z.uuid().nullable().optional(),
    fx_rate_snapshot: z.string().min(1).max(128).nullable().optional(),
    refunded_fiat_cents: z.number().int().min(0),
    refunded_credit_atoms: atomsSchema,
    status: paymentOrderStatusSchema,
    checkout_url: boundedCheckoutUrlSchema(2048).nullable(),
    paid_at: z.iso.datetime({ offset: true }).nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict()
  .superRefine((order, ctx) => {
    if (order.kind === "SUBSCRIPTION" && order.plan_id === null) {
      ctx.addIssue({
        code: "custom",
        path: ["plan_id"],
        message: "plan_id is required for SUBSCRIPTION orders",
      });
    }
    if (order.refunded_fiat_cents > order.fiat_amount_cents) {
      ctx.addIssue({
        code: "custom",
        path: ["refunded_fiat_cents"],
        message: "refunded_fiat_cents cannot exceed fiat_amount_cents",
      });
    }
    if (BigInt(order.refunded_credit_atoms) > BigInt(order.credit_atoms)) {
      ctx.addIssue({
        code: "custom",
        path: ["refunded_credit_atoms"],
        message: "refunded_credit_atoms cannot exceed credit_atoms",
      });
    }
  });

export type PaymentOrderView = z.infer<typeof paymentOrderSchema>;

export const createPaymentRefundInputSchema = z
  .object({
    payment_order_id: z.uuid(),
    fiat_cents: z.number().int().min(1).max(1_000_000_000),
    kind: paymentRefundKindSchema.default("REFUND"),
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(8).max(128),
  })
  .strict();

export type CreatePaymentRefundInput = z.infer<typeof createPaymentRefundInputSchema>;

export const paymentRefundSchema = z
  .object({
    id: z.uuid(),
    payment_order_id: z.uuid(),
    provider: paymentProviderSchema,
    external_refund_id: z.string().min(1).max(256),
    kind: paymentRefundKindSchema,
    fiat_cents: z.number().int().min(1),
    credit_atoms: atomsSchema,
    bonus_clawback_atoms: atomsSchema,
    status: paymentRefundStatusSchema,
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type PaymentRefundView = z.infer<typeof paymentRefundSchema>;

export const billingProfileSchema = z
  .object({
    legal_name: z.string().trim().min(1).max(200).optional(),
    tax_id: z.string().trim().min(1).max(64).nullable().optional(),
    billing_email: z.email().max(254).nullable().optional(),
    address_line1: z.string().trim().min(1).max(300).nullable().optional(),
    city: z.string().trim().min(1).max(120).nullable().optional(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable()
      .optional(),
    address: z.string().trim().min(1).max(500).nullable().optional(),
    email: z.email().max(254).nullable().optional(),
  })
  .strict();

export type BillingProfile = z.infer<typeof billingProfileSchema>;

export const invoiceSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    payment_order_id: z.uuid(),
    invoice_number: z.string().min(1).max(64),
    currency: fiatCurrencySchema,
    amount_cents: z.number().int().min(0),
    status: invoiceStatusSchema,
    billing_profile: billingProfileSchema,
    external_pdf_url: boundedHttpUrlSchema(2048).nullable(),
    issued_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type InvoiceView = z.infer<typeof invoiceSchema>;

export const voidInvoiceInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type VoidInvoiceInput = z.infer<typeof voidInvoiceInputSchema>;

export const createRedeemCodeInputSchema = z
  .object({
    code: z.string().trim().min(6).max(64).optional(),
    currency: settlementCurrencySchema,
    grant_atoms: positiveAtomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    max_uses: z.number().int().min(1).max(1_000_000).default(1),
  })
  .strict();

export const updateRedeemCodeInputSchema = z
  .object({
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    max_uses: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict()
  .refine((v) => v.expires_at !== undefined || v.max_uses !== undefined, {
    message: "At least one of expires_at or max_uses must be provided",
  });

export type UpdateRedeemCodeInput = z.infer<typeof updateRedeemCodeInputSchema>;

export const claimRedeemCodeInputSchema = z
  .object({
    code: z.string().trim().min(4).max(64),
  })
  .strict();

export const redeemCodeSchema = z
  .object({
    id: z.uuid(),
    code_prefix: z.string().min(1).max(32),
    currency: settlementCurrencySchema,
    grant_atoms: positiveAtomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable(),
    max_uses: z.number().int().min(1),
    used_count: z.number().int().min(0),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict()
  .refine((rc) => rc.used_count <= rc.max_uses, {
    path: ["used_count"],
    message: "used_count cannot exceed max_uses",
  });

export type RedeemCodeView = z.infer<typeof redeemCodeSchema>;

export const redeemCodeClaimResponseSchema = z
  .object({
    code_id: z.uuid(),
    organization_id: z.uuid(),
    wallet_grant_id: z.uuid(),
    currency: settlementCurrencySchema,
    grant_atoms: positiveAtomsSchema,
    claimed_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export const referralRewardSchema = z
  .object({
    id: z.uuid(),
    referrer_org_id: z.uuid(),
    referee_org_id: z.uuid(),
    trigger_type: referralTriggerTypeSchema,
    trigger_id: z.string().min(1).max(256),
    currency: settlementCurrencySchema,
    reward_atoms: positiveAtomsSchema,
    clawed_back_atoms: atomsSchema,
    wallet_grant_id: z.uuid(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict()
  .superRefine((reward, ctx) => {
    if (reward.referrer_org_id === reward.referee_org_id) {
      ctx.addIssue({
        code: "custom",
        path: ["referee_org_id"],
        message: "Self-referral rewards are forbidden",
      });
    }
    if (BigInt(reward.clawed_back_atoms) > BigInt(reward.reward_atoms)) {
      ctx.addIssue({
        code: "custom",
        path: ["clawed_back_atoms"],
        message: "clawed_back_atoms cannot exceed reward_atoms",
      });
    }
  });

export type ReferralRewardView = z.infer<typeof referralRewardSchema>;

export const referralSummarySchema = z
  .object({
    referral_code: z.string().min(1).max(64),
    currency: settlementCurrencySchema,
    total_referrals: z.number().int().min(0),
    total_reward_atoms: atomsSchema,
    total_clawed_back_atoms: atomsSchema,
  })
  .strict();
