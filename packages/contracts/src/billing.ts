import { operations } from "@gateway/ai/values";
import { z } from "zod";

const MAX_BIGINT = 9_223_372_036_854_775_807n;
const MIN_BIGINT = -9_223_372_036_854_775_808n;

export const currencySchema = z.string().regex(/^[A-Z]{3,8}$/);
export const settlementCurrencySchema = currencySchema;
export const fiatCurrencySchema = currencySchema;
export const rationalNumeratorSchema = z.string().regex(/^(0|[1-9][0-9]{0,37})$/);
export const positiveRationalPartSchema = z.string().regex(/^[1-9][0-9]{0,37}$/);
export const atomsSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine((v) => BigInt(v) <= MAX_BIGINT, "Value exceeds signed 64-bit integer maximum");
export const positiveAtomsSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((v) => BigInt(v) <= MAX_BIGINT, "Value exceeds signed 64-bit integer maximum");
export const signedAtomsSchema = z
  .string()
  .regex(/^(0|-?[1-9][0-9]{0,18})$/)
  .refine((v) => {
    const n = BigInt(v);
    return n >= MIN_BIGINT && n <= MAX_BIGINT;
  }, "Value must be within signed 64-bit integer bounds");
export const nonZeroSignedAtomsSchema = z
  .string()
  .regex(/^-?[1-9][0-9]{0,18}$/)
  .refine((v) => {
    const n = BigInt(v);
    return n >= MIN_BIGINT && n <= MAX_BIGINT;
  }, "Value must be a non-zero signed 64-bit integer");
export const quantityStringSchema = z.string().regex(/^(0|[1-9][0-9]{0,37})(\.[0-9]{1,18})?$/);
export const queryBooleanSchema = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}, z.boolean());

export const walletGrantSourceSchema = z.enum([
  "SIGNUP_BONUS",
  "TOPUP_BONUS",
  "REDEEM_CODE",
  "REFERRAL_REWARD",
  "ADMIN_GRANT",
]);

export const walletTransactionKindSchema = z.enum([
  "TOPUP",
  "USAGE_BATCH",
  "CHARGE_REFUND",
  "REFUND",
  "CHARGEBACK",
  "GRANT_CREDIT",
  "GRANT_EXPIRE",
  "SUBSCRIPTION_GRANT",
  "SUBSCRIPTION_RESET",
  "SUBSCRIPTION_EXPIRE",
  "REDEEM",
  "REFERRAL_REWARD",
  "REFERRAL_CLAWBACK",
  "ADMIN_ADJUST",
]);

export const usageChargeStatusSchema = z.enum(["SETTLED", "ERROR"]);

export const walletSummarySchema = z
  .object({
    organization_id: z.uuid(),
    currency: settlementCurrencySchema,
    cash_atoms: signedAtomsSchema,
    grant_remaining_atoms: atomsSchema,
    subscription_remaining_atoms: atomsSchema,
    available_atoms: atomsSchema,
    reserved_atoms: atomsSchema,
    frozen_debt: z.boolean(),
    debt_atoms: atomsSchema,
    balance_version: atomsSchema,
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict()
  .superRefine((wallet, ctx) => {
    const cash = BigInt(wallet.cash_atoms);
    const isNegative = cash < 0n;
    if (wallet.frozen_debt !== isNegative) {
      ctx.addIssue({
        code: "custom",
        path: ["frozen_debt"],
        message: "frozen_debt must match cash_atoms < 0",
      });
    }
    const expectedDebt = isNegative ? (-cash).toString() : "0";
    if (wallet.debt_atoms !== expectedDebt) {
      ctx.addIssue({
        code: "custom",
        path: ["debt_atoms"],
        message: "debt_atoms must equal max(0, -cash_atoms)",
      });
    }
  });

export type WalletSummary = z.infer<typeof walletSummarySchema>;

export const walletGrantSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    currency: settlementCurrencySchema,
    source: walletGrantSourceSchema,
    initial_atoms: positiveAtomsSchema,
    remaining_atoms: atomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable(),
    expired_at: z.iso.datetime({ offset: true }).nullable(),
    reference_id: z.string().max(256).nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict()
  .refine((grant) => BigInt(grant.remaining_atoms) <= BigInt(grant.initial_atoms), {
    path: ["remaining_atoms"],
    message: "remaining_atoms cannot exceed initial_atoms",
  });

export type WalletGrantView = z.infer<typeof walletGrantSchema>;

export const walletTransactionGrantBreakdownItemSchema = z
  .object({
    grant_id: z.uuid(),
    delta_atoms: signedAtomsSchema,
  })
  .strict();

export const walletTransactionSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    idempotency_key: z.string().min(1).max(256),
    kind: walletTransactionKindSchema,
    currency: settlementCurrencySchema,
    sub_delta_atoms: signedAtomsSchema,
    grant_delta_atoms: signedAtomsSchema,
    cash_delta_atoms: signedAtomsSchema,
    grant_breakdown: z.array(walletTransactionGrantBreakdownItemSchema),
    subscription_id: z.uuid().nullable(),
    reference_type: z.string().max(64).nullable(),
    reference_id: z.string().max(256).nullable(),
    batch_count: z.number().int().min(1).optional(),
    batch_request_ids: z.array(z.string().max(256)).optional(),
    balance_version: atomsSchema,
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type WalletTransactionView = z.infer<typeof walletTransactionSchema>;

export const usageChargeSchema = z
  .object({
    id: z.uuid(),
    request_id: z.uuid(),
    created_at: z.iso.datetime({ offset: true }),
    organization_id: z.uuid(),
    api_key_id: z.uuid().nullable(),
    model_id: z.uuid(),
    channel_id: z.uuid().nullable(),
    channel_key_id: z.uuid().nullable(),
    operation: z.enum(operations),
    status: usageChargeStatusSchema,
    input_tokens: atomsSchema,
    output_tokens: atomsSchema,
    cache_read_tokens: atomsSchema,
    cache_write_5m_tokens: atomsSchema,
    cache_write_1h_tokens: atomsSchema,
    reasoning_tokens: atomsSchema,
    media_units: atomsSchema,
    customer_currency: settlementCurrencySchema,
    customer_cost_atoms: atomsSchema,
    sub_deducted_atoms: atomsSchema,
    grant_deducted_atoms: atomsSchema,
    cash_deducted_atoms: atomsSchema,
    refunded_atoms: atomsSchema,
    supplier_currency: currencySchema.optional(),
    supplier_cost_atoms: atomsSchema.optional(),
    supplier_cost_usd_atoms: atomsSchema,
    subsidy_atoms: atomsSchema.optional(),
    fx_rate_snapshot: quantityStringSchema.nullable(),
    pricing_snapshot: z.record(z.string(), z.unknown()).nullable().optional(),
    member_user_id: z.uuid().nullable().optional(),
    response_id: z.string().max(256).nullable().optional(),
    latency_ms: z.number().int().min(0),
    ttft_ms: z.number().int().min(0).nullable(),
    error_code: z.string().max(128).nullable(),
  })
  .strict()
  .superRefine((charge, ctx) => {
    const total = BigInt(charge.customer_cost_atoms);
    const decomposed =
      BigInt(charge.sub_deducted_atoms) +
      BigInt(charge.grant_deducted_atoms) +
      BigInt(charge.cash_deducted_atoms);
    if (total !== decomposed) {
      ctx.addIssue({
        code: "custom",
        path: ["customer_cost_atoms"],
        message:
          "customer_cost_atoms must equal sub_deducted_atoms + grant_deducted_atoms + cash_deducted_atoms",
      });
    }
    if (BigInt(charge.refunded_atoms) > total) {
      ctx.addIssue({
        code: "custom",
        path: ["refunded_atoms"],
        message: "refunded_atoms cannot exceed customer_cost_atoms",
      });
    }
  });

export type UsageChargeView = z.infer<typeof usageChargeSchema>;

export const usageDailyRollupSchema = z
  .object({
    day: z.iso.date(),
    organization_id: z.uuid(),
    api_key_id: z.uuid(),
    model_id: z.uuid(),
    channel_id: z.uuid(),
    customer_currency: settlementCurrencySchema,
    request_count: atomsSchema,
    error_count: atomsSchema,
    input_tokens: atomsSchema,
    output_tokens: atomsSchema,
    cache_read_tokens: atomsSchema,
    reasoning_tokens: atomsSchema,
    customer_cost_atoms: atomsSchema,
    refunded_atoms: atomsSchema,
    supplier_cost_usd_atoms: atomsSchema,
    subsidy_atoms: atomsSchema.optional(),
  })
  .strict();

export type UsageDailyRollupView = z.infer<typeof usageDailyRollupSchema>;

export const walletTransactionsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    kind: walletTransactionKindSchema.optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

export const usageChargesQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    model_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
    status: usageChargeStatusSchema.optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

export const usageDailyRollupsQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    organization_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
    model_id: z.uuid().optional(),
    channel_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => q.from <= q.to, {
    path: ["to"],
    message: "to date must be on or after from date",
  });

export const adminChargeRefundInputSchema = z
  .object({
    charge_id: z.uuid(),
    amount_atoms: positiveAtomsSchema,
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

export type AdminChargeRefundInput = z.infer<typeof adminChargeRefundInputSchema>;

export const adminWalletAdjustInputSchema = z
  .object({
    organization_id: z.uuid(),
    cash_delta_atoms: nonZeroSignedAtomsSchema,
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

export type AdminWalletAdjustInput = z.infer<typeof adminWalletAdjustInputSchema>;

export const adminWalletGrantInputSchema = z
  .object({
    organization_id: z.uuid(),
    amount_atoms: positiveAtomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

export type AdminWalletGrantInput = z.infer<typeof adminWalletGrantInputSchema>;

export const adminRevokeWalletGrantInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(8).max(128),
  })
  .strict();

export type AdminRevokeWalletGrantInput = z.infer<typeof adminRevokeWalletGrantInputSchema>;
