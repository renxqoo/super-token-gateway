import { dimensions, operations, type Dimension } from "@gateway/ai/values";
import {
  isValidIanaTimeZone,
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
  positiveAtomsSchema,
  quantityStringSchema,
} from "./billing.ts";

const attrValueSchema = z.union([z.string().max(120), z.number().finite(), z.boolean()]);
const forbiddenAttrKeys = new Set(["__proto__", "constructor", "prototype"]);

export const pricingAttributesSchema = z
  .record(z.string().min(1).max(64), attrValueSchema)
  .refine((obj) => Object.keys(obj).length <= 32, { message: "At most 32 attributes allowed" })
  .refine(
    (obj) => Object.keys(obj).every((k) => !forbiddenAttrKeys.has(k)),
    "Attribute keys cannot use prototype property names",
  );

export const pricingRationalSchema = z
  .object({
    numerator: atomsSchema,
    denominator: positiveAtomsSchema,
  })
  .strict();

export const positivePricingRationalSchema = z
  .object({
    numerator: positiveAtomsSchema,
    denominator: positiveAtomsSchema,
  })
  .strict();

export const pricingSideSchema = z.enum(["CUSTOMER", "SUPPLIER"]);
export const pricingBasisSchema = z.enum([
  "PROVIDER_USAGE",
  "INPUT_CHARACTERS",
  "REQUEST_COMPLETION",
]);
export const pricingOperationSchema = z.union([z.literal("*"), z.enum(operations)]);
export const executionModeSchema = z.enum(["SYNC", "BATCH"]);
export const modifierLayerSchema = z.enum(["PRODUCT", "COMMERCIAL"]);
export const modifierKindSchema = z.enum(["MULTIPLIER", "EXACT_RATE_CARD"]);
export const modifierStackingSchema = z.enum(["MULTIPLY", "BEST_FOR_CUSTOMER", "EXCLUSIVE"]);
export const orgPricingOverrideKindSchema = z.enum(["EXACT_PRICE", "MULTIPLIER"]);

export const dimensionRatesSchema = z.partialRecord(z.enum(dimensions), pricingRationalSchema);
export const dimensionCeilingsSchema = z.partialRecord(z.enum(dimensions), quantityStringSchema);

export const quantizerSchema = z
  .object({
    min_units: quantityStringSchema.optional(),
    step: quantityStringSchema.optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.step !== undefined && /^0(?:\.0+)?$/.test(q.step)) {
      ctx.addIssue({
        code: "custom",
        path: ["step"],
        message: "Quantizer step must be strictly positive",
      });
    }
  });

export const cliffTierSchema = z
  .object({
    min_driver: atomsSchema,
    rates: dimensionRatesSchema,
    reasoning_rate: pricingRationalSchema.optional(),
  })
  .strict();

export const cliffRuleSchema = z
  .object({
    driver: z.array(z.enum(dimensions)).min(1).max(16),
    tiers: z.array(cliffTierSchema).min(1).max(32),
  })
  .strict()
  .superRefine((cliff, ctx) => {
    if (new Set(cliff.driver).size !== cliff.driver.length) {
      ctx.addIssue({
        code: "custom",
        path: ["driver"],
        message: "Cliff driver dimensions must be distinct",
      });
    }
    for (const dim of cliff.driver) {
      if (dim === "audio_seconds" || dim === "video_seconds") {
        ctx.addIssue({
          code: "custom",
          path: ["driver"],
          message: `Decimal dimension ${dim} cannot be a cliff driver`,
        });
      }
    }
    let prev = -1n;
    for (let i = 0; i < cliff.tiers.length; i++) {
      const cur = BigInt(cliff.tiers[i]!.min_driver);
      if (i === 0 && cur !== 0n) {
        ctx.addIssue({
          code: "custom",
          path: ["tiers", 0, "min_driver"],
          message: "First cliff tier must start at min_driver 0",
        });
      }
      if (cur <= prev) {
        ctx.addIssue({
          code: "custom",
          path: ["tiers", i, "min_driver"],
          message: "Cliff tiers must have strictly ascending min_driver thresholds",
        });
      }
      prev = cur;
    }
  });

export const progressiveBandSchema = z
  .object({
    up_to: quantityStringSchema.nullable(),
    rate: pricingRationalSchema,
  })
  .strict();

export const progressiveMapSchema = z
  .partialRecord(z.enum(dimensions), z.array(progressiveBandSchema).min(1).max(32))
  .superRefine((map, ctx) => {
    for (const [dim, bands] of Object.entries(map)) {
      if (!bands) continue;
      for (let i = 0; i < bands.length; i++) {
        const band = bands[i]!;
        const isLast = i === bands.length - 1;
        if (isLast && band.up_to !== null) {
          ctx.addIssue({
            code: "custom",
            path: [dim, i, "up_to"],
            message: "Final progressive band must have up_to: null",
          });
        }
        if (!isLast && (band.up_to === null || /^0(?:\.0+)?$/.test(band.up_to))) {
          ctx.addIssue({
            code: "custom",
            path: [dim, i, "up_to"],
            message: "Non-final progressive band requires positive finite up_to",
          });
        }
      }
    }
  });

export const matrixEntrySchema = z
  .object({
    match: pricingAttributesSchema.refine(
      (obj) => Object.keys(obj).length >= 1,
      "Matrix entry requires at least one match attribute",
    ),
    rates: dimensionRatesSchema,
    quantizers: z.partialRecord(z.enum(dimensions), quantizerSchema).optional(),
    reasoning_rate: pricingRationalSchema.optional(),
    min_charge_atoms: atomsSchema.optional(),
    max_charge_atoms: atomsSchema.optional(),
  })
  .strict()
  .superRefine((entry, ctx) => {
    if (
      entry.min_charge_atoms !== undefined &&
      entry.max_charge_atoms !== undefined &&
      BigInt(entry.min_charge_atoms) > BigInt(entry.max_charge_atoms)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["max_charge_atoms"],
        message: "min_charge_atoms cannot exceed max_charge_atoms",
      });
    }
  });

export const formulaCustomExtractorSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, "Extractor name must be lowercase snake_case"),
    source: z.enum(["request", "response"]),
    path: z
      .string()
      .min(1)
      .max(256)
      .refine((p) => {
        const segs = p.split(".");
        return (
          segs.length >= 1 &&
          segs.length <= 6 &&
          segs.every((s) => /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(s) && !forbiddenAttrKeys.has(s))
        );
      }, "Invalid or unsafe extractor dot path"),
    default_value: quantityStringSchema.optional(),
    ceiling: quantityStringSchema.optional(),
  })
  .strict()
  .superRefine((ext, ctx) => {
    if (ext.source === "response" && ext.ceiling === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["ceiling"],
        message: "Response custom extractor requires a numeric ceiling",
      });
    }
  });

export const formulaDisplaySummarySchema = z
  .object({
    prompt: quantityStringSchema.optional(),
    completion: quantityStringSchema.optional(),
    unit_label: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export const formulaSpecSchema = z
  .object({
    version: z.literal(1).default(1),
    mode: z.enum(["expression", "cost_plus"]),
    expr: z.string().trim().min(1).max(4_096),
    reserve_expr: z.string().trim().min(1).max(4_096).optional(),
    custom_extractors: z.array(formulaCustomExtractorSchema).max(16).optional(),
    display_summary: formulaDisplaySummarySchema.optional(),
    async_calibrate: z.boolean().optional(),
  })
  .strict();

export type FormulaSpecContract = z.infer<typeof formulaSpecSchema>;

export const pricingSpecSchema = z
  .object({
    media_pricing: z.enum(["partitioned", "surcharge"]).optional(),
    quantizers: z.partialRecord(z.enum(dimensions), quantizerSchema).optional(),
    cliff: cliffRuleSchema.optional(),
    progressive: progressiveMapSchema.optional(),
    matrix: z.array(matrixEntrySchema).max(128).optional(),
    reasoning_rate: pricingRationalSchema.optional(),
    min_charge_atoms: atomsSchema.optional(),
    max_charge_atoms: atomsSchema.optional(),
    formula: formulaSpecSchema.optional(),
  })
  .strict()
  .superRefine((spec, ctx) => {
    if (
      spec.min_charge_atoms !== undefined &&
      spec.max_charge_atoms !== undefined &&
      BigInt(spec.min_charge_atoms) > BigInt(spec.max_charge_atoms)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["max_charge_atoms"],
        message: "min_charge_atoms cannot exceed max_charge_atoms",
      });
    }
  });

export type PricingSpecContract = z.infer<typeof pricingSpecSchema>;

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
    confirm_negative_margin: z.boolean().optional(),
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

const pricingQueryBooleanSchema = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}, z.boolean());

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
    latest_only: pricingQueryBooleanSchema.default(false),
    include_scheduled: pricingQueryBooleanSchema.default(false),
    lifecycle_status: priceVersionLifecycleStatusSchema.optional(),
    include_override_cards: pricingQueryBooleanSchema.optional(),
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
    confirm_negative_margin: z.boolean().optional(),
    allow_negative_margin: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type RevisePriceVersionInput = z.infer<typeof revisePriceVersionInputSchema>;

export const pricingModifiersQuerySchema = z
  .object({
    layer: modifierLayerSchema.optional(),
    kind: modifierKindSchema.optional(),
    enabled: pricingQueryBooleanSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  })
  .strict();

export const orgPricingOverridesQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    model_id: z.uuid().optional(),
    enabled: pricingQueryBooleanSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  })
  .strict();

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
    source: z.enum(["MANUAL", "SYNC"]),
    source_digest: z.string().regex(/^[0-9a-f]{64}$/),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type PriceVersionView = z.infer<typeof priceVersionViewSchema>;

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
  .strict();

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
    multiplier_numerator: positiveAtomsSchema.nullable().optional(),
    multiplier_denominator: positiveAtomsSchema.nullable().optional(),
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
    multiplier_numerator: positiveAtomsSchema.nullable().optional(),
    multiplier_denominator: positiveAtomsSchema.nullable().optional(),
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
    multiplier_numerator: positiveAtomsSchema.nullable(),
    multiplier_denominator: positiveAtomsSchema.nullable(),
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
    multiplier_numerator: positiveAtomsSchema.nullable().optional(),
    multiplier_denominator: positiveAtomsSchema.nullable().optional(),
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
    multiplier_numerator: positiveAtomsSchema.nullable().optional(),
    multiplier_denominator: positiveAtomsSchema.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type UpdateOrgPricingOverrideInput = z.infer<typeof updateOrgPricingOverrideInputSchema>;

export const orgPricingOverrideViewSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    model_id: z.uuid().nullable(),
    operation: pricingOperationSchema,
    override_kind: orgPricingOverrideKindSchema,
    price_version_id: z.uuid().nullable(),
    multiplier_numerator: positiveAtomsSchema.nullable(),
    multiplier_denominator: positiveAtomsSchema.nullable(),
    enabled: z.boolean(),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type OrgPricingOverrideView = z.infer<typeof orgPricingOverrideViewSchema>;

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
