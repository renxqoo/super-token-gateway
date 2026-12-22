import { z } from "zod";
import { currencySchema, positiveAtomsSchema } from "./billing.ts";

export const currencyKindSchema = z.enum(["FIAT", "VIRTUAL"]);
export type CurrencyKindContract = z.infer<typeof currencyKindSchema>;

export const createCurrencyInputSchema = z
  .object({
    code: currencySchema,
    name: z.string().trim().min(1).max(64),
    symbol: z.string().trim().min(1).max(12),
    decimals: z.number().int().min(0).max(9),
    minor_digits: z.number().int().min(0).max(4).default(2),
    kind: currencyKindSchema,
    settlement_enabled: z.boolean().default(true),
    fiat_payment_enabled: z.boolean().default(false),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.kind === "VIRTUAL" && input.fiat_payment_enabled) {
      ctx.addIssue({
        code: "custom",
        path: ["fiat_payment_enabled"],
        message: "VIRTUAL currencies cannot enable fiat_payment_enabled",
      });
    }
  })
  .refine((v) => v.minor_digits <= v.decimals, {
    message: "minor_digits must be less than or equal to decimals",
    path: ["minor_digits"],
  });

export type CreateCurrencyInput = z.infer<typeof createCurrencyInputSchema>;

export const updateCurrencyInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    symbol: z.string().trim().min(1).max(12).optional(),
    decimals: z.number().int().min(0).max(9).optional(),
    minor_digits: z.number().int().min(0).max(4).optional(),
    settlement_enabled: z.boolean().optional(),
    fiat_payment_enabled: z.boolean().optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, {
    message: "At least one currency field must be provided",
  })
  .refine(
    (v) => v.minor_digits === undefined || v.decimals === undefined || v.minor_digits <= v.decimals,
    {
      message: "minor_digits must be less than or equal to decimals",
      path: ["minor_digits"],
    },
  );

export type UpdateCurrencyInput = z.infer<typeof updateCurrencyInputSchema>;

export const currencyViewSchema = z
  .object({
    code: currencySchema,
    name: z.string().min(1).max(64),
    symbol: z.string().min(1).max(12),
    decimals: z.number().int().min(0).max(9),
    minor_digits: z.number().int().min(0).max(4),
    kind: currencyKindSchema,
    settlement_enabled: z.boolean(),
    fiat_payment_enabled: z.boolean(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type CurrencyView = z.infer<typeof currencyViewSchema>;

export const createFxRateVersionInputSchema = z
  .object({
    base_currency: currencySchema,
    quote_currency: currencySchema,
    rate_numerator: positiveAtomsSchema,
    rate_denominator: positiveAtomsSchema,
    effective_from: z.iso.datetime({ offset: true }).optional(),
    effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.base_currency === input.quote_currency) {
      ctx.addIssue({
        code: "custom",
        path: ["quote_currency"],
        message: "base_currency and quote_currency must differ",
      });
    }
    if (input.base_currency === "POINTS") {
      ctx.addIssue({
        code: "custom",
        path: ["base_currency"],
        message: "POINTS can only be used as quote_currency",
      });
    }
    if (
      input.effective_from !== undefined &&
      input.effective_to !== undefined &&
      input.effective_to !== null &&
      Date.parse(input.effective_from) >= Date.parse(input.effective_to)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["effective_to"],
        message: "effective_to must be strictly later than effective_from",
      });
    }
  });

export type CreateFxRateVersionInput = z.infer<typeof createFxRateVersionInputSchema>;

const queryBooleanSchema = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}, z.boolean());

export const fxRateVersionsQuerySchema = z
  .object({
    base_currency: currencySchema.optional(),
    quote_currency: currencySchema.optional(),
    include_cancelled: queryBooleanSchema.default(false),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();

export type FxRateVersionsQuery = z.infer<typeof fxRateVersionsQuerySchema>;

export const cancelFxRateVersionInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type CancelFxRateVersionInput = z.infer<typeof cancelFxRateVersionInputSchema>;

export const fxRateVersionViewSchema = z
  .object({
    id: z.uuid(),
    base_currency: currencySchema,
    quote_currency: currencySchema,
    rate_numerator: positiveAtomsSchema,
    rate_denominator: positiveAtomsSchema,
    effective_from: z.iso.datetime({ offset: true }),
    effective_to: z.iso.datetime({ offset: true }).nullable(),
    cancelled_at: z.iso.datetime({ offset: true }).nullable(),
    source_digest: z.string().regex(/^[0-9a-f]{64}$/),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type FxRateVersionView = z.infer<typeof fxRateVersionViewSchema>;
