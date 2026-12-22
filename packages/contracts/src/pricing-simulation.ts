import { dimensions, operations } from "@gateway/ai/values";
import { z } from "zod";
import {
  atomsSchema,
  currencySchema,
  quantityStringSchema,
  settlementCurrencySchema,
  signedAtomsSchema,
} from "./billing.ts";
import {
  modifierKindSchema,
  modifierLayerSchema,
  modifierStackingSchema,
  pricingAttributesSchema,
  pricingRationalSchema,
} from "./pricing.ts";
import { usageSchema } from "./public.ts";

export { pricingAttributesSchema };

export const marginPolicySchema = z
  .object({
    allow_negative_margin: z.boolean().optional(),
    min_margin_bps: z.number().int().min(-100_000_000).max(10_000).optional(),
    max_loss_atoms: atomsSchema.optional(),
  })
  .strict();

export const simulatePricingSchema = z
  .object({
    model: z.string().min(1).max(150),
    operation: z.enum(operations),
    currency: settlementCurrencySchema,
    organization_id: z.uuid().optional(),
    customer_group_id: z.string().min(1).max(64).optional(),
    route_id: z.uuid().optional(),
    channel_id: z.uuid().optional(),
    rated_at: z.iso.datetime({ offset: true }).optional(),
    execution_mode: z.enum(["SYNC", "BATCH"]).default("SYNC"),
    service_tier: z.string().min(1).max(64).optional(),
    region: z.string().min(1).max(64).optional(),
    attrs: pricingAttributesSchema.optional(),
    usage: usageSchema.default({}),
    input_characters: atomsSchema.optional(),
    output_bound: z.number().int().min(0).max(10_000_000).optional(),
    estimated_input_tokens: z.number().int().min(1).max(100_000_000).optional(),
    images: z.number().int().min(1).max(100).optional(),
    pages: z.number().int().min(1).max(100_000).optional(),
    search_units: z.number().int().min(1).max(100_000).optional(),
    duration_seconds: z
      .object({
        audio_seconds: quantityStringSchema.optional(),
        video_seconds: quantityStringSchema.optional(),
      })
      .strict()
      .optional(),
    request_metrics: z.record(z.string().min(1).max(32), quantityStringSchema).optional(),
    custom_metrics: z.record(z.string().min(1).max(32), quantityStringSchema).optional(),
    margin_policy: marginPolicySchema.optional(),
  })
  .strict();

export type SimulatePricingInput = z.infer<typeof simulatePricingSchema>;

export const appliedModifierViewSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    layer: modifierLayerSchema,
    kind: modifierKindSchema,
    stacking: modifierStackingSchema,
    multiplier: pricingRationalSchema.optional(),
    rate_card_id: z.string().optional(),
  })
  .strict();

export const simulatedCostComponentSchema = z
  .object({
    dimension: z.union([
      z.enum(dimensions),
      z.literal("reasoning_tokens"),
      z.string().min(1).max(64),
    ]),
    curve: z.enum(["FLAT", "CLIFF", "PROGRESSIVE", "REASONING", "FORMULA"]),
    raw_quantity: z.string(),
    quantized_quantity: z.string(),
    numerator: z.string(),
    denominator: z.string(),
  })
  .strict();

export const simulatedSideResultSchema = z
  .object({
    currency: currencySchema,
    base_currency: currencySchema,
    rate_card_id: z.string().min(1),
    matched_matrix_index: z.number().int().min(0).nullable(),
    matched_cliff_tier_index: z.number().int().min(0).nullable(),
    fx_version_id: z.string().nullable(),
    fx_rate: pricingRationalSchema.nullable(),
    atom_fx_rate: pricingRationalSchema.nullable(),
    combined_multiplier: pricingRationalSchema,
    applied_modifiers: z.array(appliedModifierViewSchema),
    components: z.array(simulatedCostComponentSchema),
    raw_atoms: atomsSchema,
    clamped_by: z.enum(["MIN_CHARGE", "MAX_CHARGE"]).nullable(),
    total_atoms: atomsSchema,
    reservation_atoms: atomsSchema.optional(),
  })
  .strict();

export const marginEvaluationViewSchema = z
  .object({
    comparable: z.boolean(),
    customer_currency: currencySchema,
    supplier_currency: currencySchema,
    customer_atoms: atomsSchema,
    supplier_atoms: atomsSchema,
    normalized_supplier_atoms: atomsSchema.nullable(),
    supplier_usd_atoms: atomsSchema.nullable().optional(),
    gross_margin_atoms: signedAtomsSchema.nullable(),
    margin_bps: signedAtomsSchema.nullable(),
    is_negative_margin: z.boolean().nullable(),
    allowed: z.boolean(),
    reason: z.string().nullable(),
  })
  .strict();

export const simulatePricingResponseSchema = z
  .object({
    rated_at: z.iso.datetime({ offset: true }),
    customer: simulatedSideResultSchema,
    supplier: simulatedSideResultSchema.nullable(),
    margin: marginEvaluationViewSchema.nullable(),
  })
  .strict();

export type SimulatePricingResponse = z.infer<typeof simulatePricingResponseSchema>;
