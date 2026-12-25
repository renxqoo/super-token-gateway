import { isValidIanaTimeZone } from "@gateway/kernel";
import { z } from "zod";
import { currencySchema, positiveRationalPartSchema, queryBooleanSchema } from "./billing.ts";
import {
  executionModeSchema,
  modifierKindSchema,
  modifierLayerSchema,
  modifierStackingSchema,
  orgPricingOverrideKindSchema,
  pricingAttributesSchema,
  pricingOperationSchema,
  pricingSideSchema,
} from "./pricing-spec.ts";

export const pricingModifiersQuerySchema = z
  .object({
    layer: modifierLayerSchema.optional(),
    kind: modifierKindSchema.optional(),
    enabled: queryBooleanSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  })
  .strict();

export const orgPricingOverridesQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    model_id: z.uuid().optional(),
    enabled: queryBooleanSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  })
  .strict();

export const timeWindowSchema = z
  .object({
    timezone: z.string().min(1).max(100).refine(isValidIanaTimeZone, "Invalid IANA timezone"),
    days_of_week: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, "days_of_week entries must be unique")
      .optional(),
    start_minute: z.number().int().min(0).max(1439),
    end_minute: z.number().int().min(0).max(1440),
  })
  .strict()
  .refine((w) => w.start_minute !== w.end_minute, {
    path: ["end_minute"],
    message: "start_minute and end_minute must differ",
  });

export type TimeWindowContract = z.infer<typeof timeWindowSchema>;

export const pricingModifierMatchSchema = z
  .object({
    side: pricingSideSchema.optional(),
    currency: currencySchema.optional(),
    model: z.string().min(1).max(150).optional(),
    operation: pricingOperationSchema.optional(),
    execution_mode: executionModeSchema.optional(),
    service_tier: z.string().min(1).max(64).optional(),
    region: z.string().min(1).max(64).optional(),
    organization_id: z.uuid().optional(),
    billing_account_id: z.uuid().optional(),
    customer_group_id: z.string().min(1).max(64).optional(),
    channel_id: z.uuid().optional(),
    upstream_account_id: z.string().min(1).max(128).optional(),
    attrs: pricingAttributesSchema.optional(),
  })
  .strict()
  .refine((m) => m.organization_id === undefined || m.billing_account_id === undefined, {
    path: ["billing_account_id"],
    message: "organization_id and billing_account_id cannot both be set",
  });

export type PricingModifierMatchContract = z.infer<typeof pricingModifierMatchSchema>;

export const createPricingModifierInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    layer: modifierLayerSchema,
    kind: modifierKindSchema,
    stacking: modifierStackingSchema,
    priority: z.number().int().min(-100_000).max(100_000).default(0),
    enabled: z.boolean().default(true),
    effective_from: z.iso.datetime({ offset: true }).nullable().optional(),
    effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
    time_windows: z.array(timeWindowSchema).max(32).default([]),
    match: pricingModifierMatchSchema.default({}),
    multiplier_numerator: positiveRationalPartSchema.nullable().optional(),
    multiplier_denominator: positiveRationalPartSchema.nullable().optional(),
    rate_card_price_version_id: z.uuid().nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (
      input.effective_from &&
      input.effective_to &&
      Date.parse(input.effective_from) >= Date.parse(input.effective_to)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["effective_to"],
        message: "effective_to must be strictly later than effective_from",
      });
    }
    if (input.kind === "MULTIPLIER") {
      if (!input.multiplier_numerator || !input.multiplier_denominator) {
        ctx.addIssue({
          code: "custom",
          path: ["multiplier_numerator"],
          message: "MULTIPLIER modifier requires multiplier_numerator and multiplier_denominator",
        });
      }
      if (input.rate_card_price_version_id) {
        ctx.addIssue({
          code: "custom",
          path: ["rate_card_price_version_id"],
          message: "MULTIPLIER modifier cannot specify rate_card_price_version_id",
        });
      }
    } else {
      if (input.stacking === "BEST_FOR_CUSTOMER") {
        ctx.addIssue({
          code: "custom",
          path: ["stacking"],
          message: "EXACT_RATE_CARD modifier cannot use BEST_FOR_CUSTOMER stacking",
        });
      }
      if (!input.rate_card_price_version_id) {
        ctx.addIssue({
          code: "custom",
          path: ["rate_card_price_version_id"],
          message: "EXACT_RATE_CARD modifier requires rate_card_price_version_id",
        });
      }
      if (input.multiplier_numerator || input.multiplier_denominator) {
        ctx.addIssue({
          code: "custom",
          path: ["multiplier_numerator"],
          message: "EXACT_RATE_CARD modifier cannot specify multiplier fields",
        });
      }
    }
  });

export type CreatePricingModifierInput = z.infer<typeof createPricingModifierInputSchema>;

export const updatePricingModifierInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    priority: z.number().int().min(-100_000).max(100_000).optional(),
    enabled: z.boolean().optional(),
    stacking: modifierStackingSchema.optional(),
    effective_from: z.iso.datetime({ offset: true }).nullable().optional(),
    effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
    time_windows: z.array(timeWindowSchema).max(32).optional(),
    match: pricingModifierMatchSchema.optional(),
    multiplier_numerator: positiveRationalPartSchema.nullable().optional(),
    multiplier_denominator: positiveRationalPartSchema.nullable().optional(),
    rate_card_price_version_id: z.uuid().nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (Object.keys(input).length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "At least one modifier field must be provided",
      });
    }
    if (
      input.effective_from &&
      input.effective_to &&
      Date.parse(input.effective_from) >= Date.parse(input.effective_to)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["effective_to"],
        message: "effective_to must be strictly later than effective_from",
      });
    }
    const hasMultiplier =
      (input.multiplier_numerator !== undefined && input.multiplier_numerator !== null) ||
      (input.multiplier_denominator !== undefined && input.multiplier_denominator !== null);
    const hasRateCard =
      input.rate_card_price_version_id !== undefined && input.rate_card_price_version_id !== null;
    if (hasMultiplier && hasRateCard) {
      ctx.addIssue({
        code: "custom",
        path: ["rate_card_price_version_id"],
        message: "Cannot combine multiplier fields with rate_card_price_version_id",
      });
    }
    if (
      (input.multiplier_numerator !== undefined &&
        input.multiplier_numerator !== null &&
        input.multiplier_denominator === null) ||
      (input.multiplier_denominator !== undefined &&
        input.multiplier_denominator !== null &&
        input.multiplier_numerator === null)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["multiplier_numerator"],
        message: "multiplier_numerator and multiplier_denominator cannot contradict each other",
      });
    }
  });

export type UpdatePricingModifierInput = z.infer<typeof updatePricingModifierInputSchema>;

export const pricingModifierViewSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(160),
    layer: modifierLayerSchema,
    kind: modifierKindSchema,
    stacking: modifierStackingSchema,
    priority: z.number().int(),
    enabled: z.boolean(),
    effective_from: z.iso.datetime({ offset: true }).nullable(),
    effective_to: z.iso.datetime({ offset: true }).nullable(),
    time_windows: z.array(timeWindowSchema),
    match: pricingModifierMatchSchema,
    multiplier_numerator: positiveRationalPartSchema.nullable(),
    multiplier_denominator: positiveRationalPartSchema.nullable(),
    rate_card_price_version_id: z.uuid().nullable(),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type PricingModifierView = z.infer<typeof pricingModifierViewSchema>;

export const createOrgPricingOverrideInputSchema = z
  .object({
    organization_id: z.uuid(),
    model_id: z.uuid().nullable().optional(),
    operation: pricingOperationSchema.default("*"),
    override_kind: orgPricingOverrideKindSchema,
    price_version_id: z.uuid().nullable().optional(),
    multiplier_numerator: positiveRationalPartSchema.nullable().optional(),
    multiplier_denominator: positiveRationalPartSchema.nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.override_kind === "EXACT_PRICE") {
      if (!input.model_id) {
        ctx.addIssue({
          code: "custom",
          path: ["model_id"],
          message: "EXACT_PRICE override requires model_id",
        });
      }
      if (!input.price_version_id) {
        ctx.addIssue({
          code: "custom",
          path: ["price_version_id"],
          message: "EXACT_PRICE override requires price_version_id",
        });
      }
      if (input.multiplier_numerator || input.multiplier_denominator) {
        ctx.addIssue({
          code: "custom",
          path: ["multiplier_numerator"],
          message: "EXACT_PRICE override cannot specify multiplier fields",
        });
      }
    } else {
      if (!input.multiplier_numerator || !input.multiplier_denominator) {
        ctx.addIssue({
          code: "custom",
          path: ["multiplier_numerator"],
          message: "MULTIPLIER override requires multiplier_numerator and multiplier_denominator",
        });
      }
      if (input.price_version_id) {
        ctx.addIssue({
          code: "custom",
          path: ["price_version_id"],
          message: "MULTIPLIER override cannot specify price_version_id",
        });
      }
    }
  });

export type CreateOrgPricingOverrideInput = z.infer<typeof createOrgPricingOverrideInputSchema>;

export const updateOrgPricingOverrideInputSchema = z
  .object({
    price_version_id: z.uuid().nullable().optional(),
    multiplier_numerator: positiveRationalPartSchema.nullable().optional(),
    multiplier_denominator: positiveRationalPartSchema.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (Object.keys(input).length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "At least one override field must be provided",
      });
    }
    const hasMultiplier =
      (input.multiplier_numerator !== undefined && input.multiplier_numerator !== null) ||
      (input.multiplier_denominator !== undefined && input.multiplier_denominator !== null);
    const hasPriceVersion = input.price_version_id !== undefined && input.price_version_id !== null;
    if (hasMultiplier && hasPriceVersion) {
      ctx.addIssue({
        code: "custom",
        path: ["price_version_id"],
        message: "Cannot combine multiplier fields with price_version_id",
      });
    }
    if (
      (input.multiplier_numerator !== undefined &&
        input.multiplier_numerator !== null &&
        input.multiplier_denominator === null) ||
      (input.multiplier_denominator !== undefined &&
        input.multiplier_denominator !== null &&
        input.multiplier_numerator === null)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["multiplier_numerator"],
        message: "multiplier_numerator and multiplier_denominator cannot contradict each other",
      });
    }
  });

export type UpdateOrgPricingOverrideInput = z.infer<typeof updateOrgPricingOverrideInputSchema>;

export const orgPricingOverrideViewSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    model_id: z.uuid().nullable(),
    operation: pricingOperationSchema,
    override_kind: orgPricingOverrideKindSchema,
    price_version_id: z.uuid().nullable(),
    multiplier_numerator: positiveRationalPartSchema.nullable(),
    multiplier_denominator: positiveRationalPartSchema.nullable(),
    enabled: z.boolean(),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type OrgPricingOverrideView = z.infer<typeof orgPricingOverrideViewSchema>;
