import { z } from "zod";
import { validateUsage, type AdaptiveRoutingSetting } from "@gateway/kernel";
import type { RequestPolicy } from "@gateway/ai";
import { dimensions } from "@gateway/ai/values";
import { atomsSchema, currencySchema, quantityStringSchema } from "./billing.ts";

export const PLAYGROUND_PROXY_HEADER = "x-gateway-playground-proxy";
export const ADMIN_PLAYGROUND_SCOPE = "admin";

const positiveInteger = z.string().regex(/^[1-9][0-9]{0,37}$/);
export const adaptiveRoutingSchema = z.union([
  z
    .object({
      operations: z.tuple([z.literal("chat")]),
      mode: z.enum(["observe", "active"]),
      execution_policy: z.enum(["route", "protected"]),
      first_content_target_ms: z.number().int().min(1).max(300_000),
      supplier_reserve_limit: z
        .object({ currency: currencySchema, atoms: atomsSchema })
        .strict()
        .optional(),
    })
    .strict(),
  z.literal(false),
  z.null(),
]) satisfies z.ZodType<AdaptiveRoutingSetting>;
const rateSchema = z.object({ numerator: atomsSchema, denominator: positiveInteger }).strict();
export const pricingSchema = z
  .object({
    currency: currencySchema,
    rates: z.partialRecord(z.enum(dimensions), rateSchema),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.rates.cache_write_tokens &&
      (value.rates.cache_write_5m_tokens || value.rates.cache_write_1h_tokens)
    )
      context.addIssue({
        code: "custom",
        message: "Choose aggregate or TTL-specific cache write rates",
      });
    for (const prefix of ["audio", "video"] as const) {
      if (value.rates[`${prefix}_ms`] && value.rates[`${prefix}_seconds`])
        context.addIssue({ code: "custom", message: "Choose one duration unit per media type" });
    }
  });
const parameterPath = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|\*))*$/)
  .max(200);
const parameterRange = z
  .object({ minimum: z.number().finite().optional(), maximum: z.number().finite().optional() })
  .strict()
  .refine(
    (v) =>
      (v.minimum !== undefined || v.maximum !== undefined) &&
      !(v.minimum !== undefined && v.maximum !== undefined && v.minimum > v.maximum),
    "A parameter range requires ordered bounds",
  );
const parameterPolicySchema = z
  .object({
    allowed_parameters: z
      .array(
        z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
          .max(100),
      )
      .max(100)
      .optional(),
    blocked_parameters: z.array(parameterPath).max(100).optional(),
    parameter_ranges: z
      .record(parameterPath, parameterRange)
      .refine((v) => Object.keys(v).length <= 100, "Too many parameter ranges")
      .optional(),
  })
  .strict();
export const upstreamParameterPolicySchema = parameterPolicySchema.extend({
  parameter_values: z
    .record(parameterPath, z.array(z.string().min(1).max(200)).min(1).max(100))
    .refine((v) => Object.keys(v).length <= 100, "Too many parameter value lists")
    .optional(),
});
export const requestPolicySchema = parameterPolicySchema.extend({
  conversion_mode: z.enum(["strict", "compat"]).optional(),
  upstream: z
    .partialRecord(
      z.enum(["chat", "responses", "messages", "gemini"]),
      upstreamParameterPolicySchema,
    )
    .optional(),
}) satisfies z.ZodType<RequestPolicy>;
export const usageSchema = z
  .partialRecord(z.enum([...dimensions, "reasoning_tokens"]), quantityStringSchema)
  .superRefine((usage, context) => {
    try {
      validateUsage(usage);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      context.addIssue({ code: "custom", message: error.message });
    }
  });
