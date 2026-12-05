import { z } from "zod";
import { currencySchema, nonNegativeAtomsSchema, positiveDecimalSchema } from "./shared.ts";

const walletPolicyEnum = z.enum(["GIFT_FIRST", "CASH_FIRST", "EARLIEST_EXPIRY"]);
const walletPolicyModeEnum = z.enum(["INHERIT", "CUSTOM"]);
const debtPolicyEnum = z.enum(["APPLY_AND_FREEZE", "PIN_INDEBTED_AS_CUSTOM"]);

export const creditPolicySchema = z
  .object({
    currency: currencySchema.optional(),
    expected_version: nonNegativeAtomsSchema,
    credit_limit_mode: walletPolicyModeEnum.optional(),
    credit_limit_atoms: nonNegativeAtomsSchema.optional(),
    credit_limit_decimal: positiveDecimalSchema.optional(),
    wallet_policy_mode: walletPolicyModeEnum.optional(),
    policy: walletPolicyEnum.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasLimit =
      value.credit_limit_atoms !== undefined || value.credit_limit_decimal !== undefined;
    if (value.credit_limit_mode === "INHERIT" && hasLimit) {
      ctx.addIssue({
        code: "custom",
        path: ["credit_limit_atoms"],
        message: "Cannot supply credit_limit when credit_limit_mode is INHERIT",
      });
    }
    if (value.wallet_policy_mode === "INHERIT" && value.policy !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["policy"],
        message: "Cannot supply policy when wallet_policy_mode is INHERIT",
      });
    }
    if (
      !hasLimit &&
      value.policy === undefined &&
      value.credit_limit_mode === undefined &&
      value.wallet_policy_mode === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["credit_limit_atoms"],
        message: "At least one credit limit or wallet policy update is required",
      });
    }
  });

export const reconcileCreditPolicySchema = z
  .object({
    resolution: z.enum(["ADOPT_GATEWAY_AS_CUSTOM", "FORCE_INHERIT_DEFAULT"]),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const defaultCreditPolicySchema = z
  .object({
    default_credit_limit_atoms: nonNegativeAtomsSchema.optional(),
    default_credit_limit_decimal: positiveDecimalSchema.optional(),
    default_wallet_policy: walletPolicyEnum.optional(),
    expected_revision: z.number().int().min(0).optional(),
    dry_run: z.boolean().default(false),
    debt_policy: debtPolicyEnum.default("APPLY_AND_FREEZE"),
    pin_billing_account_ids: z.array(z.uuid()).max(500).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const batchCreditPolicySchema = z
  .object({
    scope: z.enum(["ALL_BILLING_ACCOUNTS", "ORGANIZATION", "USER", "BILLING_ACCOUNTS"]),
    org_id: z.uuid().optional(),
    user_id: z.uuid().optional(),
    billing_account_ids: z.array(z.uuid()).min(1).max(500).optional(),
    only_default_billing_account: z.boolean().optional(),
    currency: currencySchema.optional(),
    only_inherited: z.boolean().optional(),
    mode: walletPolicyModeEnum.default("CUSTOM"),
    credit_limit_atoms: nonNegativeAtomsSchema.optional(),
    credit_limit_decimal: positiveDecimalSchema.optional(),
    policy: walletPolicyEnum.optional(),
    dry_run: z.boolean().default(false),
    reason: z.string().min(1).max(500),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasLimit =
      value.credit_limit_atoms !== undefined || value.credit_limit_decimal !== undefined;
    if (value.mode === "INHERIT" && hasLimit) {
      ctx.addIssue({
        code: "custom",
        path: ["credit_limit_atoms"],
        message: "Cannot supply credit_limit when batch mode is INHERIT",
      });
    }
    if (value.mode === "CUSTOM" && !hasLimit) {
      ctx.addIssue({
        code: "custom",
        path: ["credit_limit_atoms"],
        message: "credit_limit_atoms or credit_limit_decimal is required when batch mode is CUSTOM",
      });
    }
  });
