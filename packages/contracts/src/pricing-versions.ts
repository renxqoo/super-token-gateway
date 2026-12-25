import { dimensions, type Dimension } from "@gateway/ai/values";
import {
  validateRateCard,
  type CliffRule,
  type FormulaSpec,
  type MatrixEntry,
  type Quantizer,
  type RateCard,
} from "@gateway/kernel";
import { z } from "zod";
import {
  atomsSchema,
  currencySchema,
  quantityStringSchema,
  queryBooleanSchema,
} from "./billing.ts";
import {
  cliffRuleSchema,
  dimensionCeilingsSchema,
  dimensionRatesSchema,
  formulaSpecSchema,
  matrixEntrySchema,
  pricingAttributesSchema,
  pricingBasisSchema,
  pricingOperationSchema,
  pricingSideSchema,
  pricingSpecSchema,
} from "./pricing-spec.ts";

function toKernelQuantizers(
  map: Partial<Record<Dimension, { min_units?: string | undefined; step?: string | undefined }>>,
): Partial<Record<Dimension, Quantizer>> {
  const out: Partial<Record<Dimension, Quantizer>> = {};
  for (const [dim, q] of Object.entries(map)) {
    if (!q) continue;
    out[dim as Dimension] = {
      ...(q.min_units !== undefined ? { min_units: q.min_units } : {}),
      ...(q.step !== undefined ? { step: q.step } : {}),
    };
  }
  return out;
}

function toKernelCliff(cliff: z.infer<typeof cliffRuleSchema>): CliffRule {
  return {
    driver: cliff.driver,
    tiers: cliff.tiers.map((t) => ({
      min_driver: t.min_driver,
      rates: t.rates,
      ...(t.reasoning_rate !== undefined ? { reasoning_rate: t.reasoning_rate } : {}),
    })),
  };
}

function toKernelMatrix(entries: readonly z.infer<typeof matrixEntrySchema>[]): MatrixEntry[] {
  return entries.map((e) => ({
    match: e.match,
    rates: e.rates,
    ...(e.quantizers !== undefined ? { quantizers: toKernelQuantizers(e.quantizers) } : {}),
    ...(e.reasoning_rate !== undefined ? { reasoning_rate: e.reasoning_rate } : {}),
    ...(e.min_charge_atoms !== undefined ? { min_charge_atoms: e.min_charge_atoms } : {}),
    ...(e.max_charge_atoms !== undefined ? { max_charge_atoms: e.max_charge_atoms } : {}),
  }));
}

export const createPriceVersionInputSchema = z
  .object({
    model_id: z.uuid().nullable().optional(),
    operation: pricingOperationSchema.default("*"),
    side: pricingSideSchema,
    currency: currencySchema,
    basis: pricingBasisSchema.default("PROVIDER_USAGE"),
    rates: dimensionRatesSchema.default({}),
    ceilings: dimensionCeilingsSchema.default({}),
    pricing_spec: pricingSpecSchema.default({}),
    effective_from: z.iso.datetime({ offset: true }).optional(),
    source: z.enum(["MANUAL", "SYNC"]).default("MANUAL"),
    is_dedicated: z.boolean().optional(),
    allow_negative_margin: z.boolean().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const spec = input.pricing_spec;
    const card: RateCard = {
      id: "draft",
      side: input.side,
      currency: input.currency,
      basis: input.basis,
      operation: input.operation,
      rates: input.rates,
      ceilings: input.ceilings,
      ...(spec.media_pricing !== undefined ? { media_pricing: spec.media_pricing } : {}),
      ...(spec.quantizers !== undefined ? { quantizers: toKernelQuantizers(spec.quantizers) } : {}),
      ...(spec.cliff !== undefined ? { cliff: toKernelCliff(spec.cliff) } : {}),
      ...(spec.progressive !== undefined ? { progressive: spec.progressive } : {}),
      ...(spec.matrix !== undefined ? { matrix: toKernelMatrix(spec.matrix) } : {}),
      ...(spec.reasoning_rate !== undefined ? { reasoning_rate: spec.reasoning_rate } : {}),
      ...(spec.min_charge_atoms !== undefined ? { min_charge_atoms: spec.min_charge_atoms } : {}),
      ...(spec.max_charge_atoms !== undefined ? { max_charge_atoms: spec.max_charge_atoms } : {}),
      ...(spec.formula !== undefined ? { formula: spec.formula as FormulaSpec } : {}),
    };
    try {
      validateRateCard(card);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : "Invalid price version rate card",
      });
    }
  });

export type CreatePriceVersionInput = z.infer<typeof createPriceVersionInputSchema>;

export const priceVersionLifecycleStatusSchema = z.enum([
  "ACTIVE",
  "SCHEDULED",
  "SUPERSEDED",
  "RETIRED",
  "CANCELLED",
]);

export type PriceVersionLifecycleStatus = z.infer<typeof priceVersionLifecycleStatusSchema>;

export const priceVersionsQuerySchema = z
  .object({
    model_id: z.uuid().optional(),
    operation: pricingOperationSchema.optional(),
    side: pricingSideSchema.optional(),
    currency: currencySchema.optional(),
    latest_only: queryBooleanSchema.default(false),
    include_scheduled: queryBooleanSchema.default(false),
    lifecycle_status: priceVersionLifecycleStatusSchema.optional(),
    include_override_cards: queryBooleanSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();

export const cancelPriceVersionInputSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type CancelPriceVersionInput = z.infer<typeof cancelPriceVersionInputSchema>;

export const retirePriceVersionInputSchema = z
  .object({
    effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type RetirePriceVersionInput = z.infer<typeof retirePriceVersionInputSchema>;

export const revisePriceVersionInputSchema = z
  .object({
    model_id: z.uuid().nullable().optional(),
    operation: pricingOperationSchema.optional(),
    side: pricingSideSchema.optional(),
    currency: currencySchema.optional(),
    basis: pricingBasisSchema.optional(),
    rates: dimensionRatesSchema.optional(),
    ceilings: dimensionCeilingsSchema.optional(),
    pricing_spec: pricingSpecSchema.optional(),
    effective_from: z.iso.datetime({ offset: true }).optional(),
    source: z.enum(["MANUAL", "SYNC"]).optional(),
    allow_negative_margin: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type RevisePriceVersionInput = z.infer<typeof revisePriceVersionInputSchema>;

export const priceVersionViewSchema = z
  .object({
    id: z.uuid(),
    model_id: z.uuid().nullable(),
    operation: pricingOperationSchema,
    side: pricingSideSchema,
    currency: currencySchema,
    basis: pricingBasisSchema,
    rates: dimensionRatesSchema,
    ceilings: dimensionCeilingsSchema,
    pricing_spec: pricingSpecSchema,
    version: z.number().int().min(1),
    effective_from: z.iso.datetime({ offset: true }),
    effective_to: z.iso.datetime({ offset: true }).nullable(),
    cancelled_at: z.iso.datetime({ offset: true }).nullable(),
    lifecycle_status: priceVersionLifecycleStatusSchema,
    is_dedicated: z.boolean().optional(),
    source: z.enum(["MANUAL", "SYNC"]),
    source_digest: z.string().regex(/^[0-9a-f]{64}$/),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type PriceVersionView = z.infer<typeof priceVersionViewSchema>;

export const previewFormulaProbeSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    usage: z
      .partialRecord(z.enum([...dimensions, "reasoning_tokens"]), quantityStringSchema)
      .default({}),
    estimated_input_tokens: z.number().int().min(1).max(100_000_000).optional(),
    output_bound: z.number().int().min(0).max(10_000_000).optional(),
    input_characters: atomsSchema.optional(),
    images: z.number().int().min(0).max(1_000).optional(),
    video_seconds: quantityStringSchema.optional(),
    audio_seconds: quantityStringSchema.optional(),
    attrs: pricingAttributesSchema.optional(),
    request_metrics: z.record(z.string().min(1).max(32), quantityStringSchema).optional(),
    custom_metrics: z.record(z.string().min(1).max(32), quantityStringSchema).optional(),
  })
  .strict();

export const previewFormulaInputSchema = z
  .object({
    model_id: z.uuid().nullable().optional(),
    operation: pricingOperationSchema.default("*"),
    side: pricingSideSchema,
    currency: currencySchema,
    formula: formulaSpecSchema,
    ceilings: dimensionCeilingsSchema.default({}),
    probes: z.array(previewFormulaProbeSchema).max(12).optional(),
  })
  .strict();

export type PreviewFormulaInput = z.infer<typeof previewFormulaInputSchema>;
