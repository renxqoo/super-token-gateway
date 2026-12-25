import { dimensions, operations } from "@gateway/ai/values";
import { compareRational, parseDecimalToRational, type ExactRational } from "@gateway/kernel";
import { z } from "zod";
import {
  atomsSchema,
  positiveRationalPartSchema,
  quantityStringSchema,
  rationalNumeratorSchema,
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
    numerator: rationalNumeratorSchema,
    denominator: positiveRationalPartSchema,
  })
  .strict();

export const positivePricingRationalSchema = z
  .object({
    numerator: positiveRationalPartSchema,
    denominator: positiveRationalPartSchema,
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
      let prev: ExactRational | null = null;
      for (let i = 0; i < bands.length; i++) {
        const band = bands[i]!;
        const isLast = i === bands.length - 1;
        if (isLast) {
          if (band.up_to !== null) {
            ctx.addIssue({
              code: "custom",
              path: [dim, i, "up_to"],
              message: "Final progressive band must have up_to: null",
            });
          }
          continue;
        }
        if (band.up_to === null || /^0(?:\.0+)?$/.test(band.up_to)) {
          ctx.addIssue({
            code: "custom",
            path: [dim, i, "up_to"],
            message: "Non-final progressive band requires positive finite up_to",
          });
          continue;
        }
        const cur = parseDecimalToRational(band.up_to);
        if (prev !== null && compareRational(cur, prev) <= 0) {
          ctx.addIssue({
            code: "custom",
            path: [dim, i, "up_to"],
            message: "Progressive bands must have strictly ascending up_to thresholds",
          });
        }
        prev = cur;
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
