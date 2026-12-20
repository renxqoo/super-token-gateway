import { z } from "zod";
import {
  expandAdaptiveRoutingPreset,
  validateUsage,
  type AdaptiveRoutingOperation,
  type AdaptiveRoutingSetting,
} from "@gateway/kernel";
import type { RequestPolicy } from "@gateway/ai";
import { dimensions, protocols, usageAliasTargets } from "@gateway/ai/values";
import { atomsSchema, currencySchema, quantityStringSchema } from "./billing.ts";

export const PLAYGROUND_PROXY_HEADER = "x-gateway-playground-proxy";
export const ADMIN_PLAYGROUND_SCOPE = "admin";

const positiveInteger = z.string().regex(/^[1-9][0-9]{0,37}$/);
const adaptiveRoutingOperationEnum = z.enum(protocols);
const adaptiveRoutingPresetEnum = z.enum([
  "agent_cache_shield",
  "balanced",
  "strict_margin",
  "profit_first",
  "vip_availability",
  "sla_first",
  "observe_pilot",
]);
const adaptiveRoutingProfileEnum = z.enum([
  "balanced",
  "cost_first",
  "experience_first",
  "availability_first",
]);
const adaptiveRoutingOperationsSchema = z
  .array(adaptiveRoutingOperationEnum)
  .min(1)
  .max(4)
  .refine(
    (ops) => new Set(ops).size === ops.length,
    "Adaptive routing operations must be unique",
  ) as unknown as z.ZodType<[AdaptiveRoutingOperation, ...AdaptiveRoutingOperation[]]>;
const semanticFallbackListSchema = z.array(z.string().trim().min(1).max(150)).max(10).optional();
const fallbackMarginModeEnum = z.enum(["no_loss", "budgeted_subsidy", "availability_first"]);
const fallbackMarginGroupOverrideSchema = z
  .object({
    mode: fallbackMarginModeEnum,
    max_loss_bps: z.number().int().min(0).max(100_000).optional(),
    max_loss_per_request_atoms: atomsSchema.optional(),
    max_loss_per_hour_atoms: atomsSchema.optional(),
  })
  .strict();
export const fallbackMarginPolicySchema = z
  .object({
    default_mode: fallbackMarginModeEnum,
    currency: currencySchema.optional(),
    max_loss_bps: z.number().int().min(0).max(100_000).optional(),
    max_loss_per_request_atoms: atomsSchema.optional(),
    max_loss_per_hour_atoms: atomsSchema.optional(),
    customer_group_overrides: z
      .record(z.string().min(1).max(120), fallbackMarginGroupOverrideSchema)
      .refine((v) => Object.keys(v).length <= 64, "Too many customer group overrides")
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.default_mode === "budgeted_subsidy" &&
      (!value.max_loss_per_request_atoms || !value.max_loss_per_hour_atoms)
    ) {
      context.addIssue({
        code: "custom",
        path: ["default_mode"],
        message: "budgeted_subsidy requires max_loss_per_request_atoms and max_loss_per_hour_atoms",
      });
    }
    for (const [group, override] of Object.entries(value.customer_group_overrides ?? {})) {
      const perReq = override.max_loss_per_request_atoms ?? value.max_loss_per_request_atoms;
      const perHour = override.max_loss_per_hour_atoms ?? value.max_loss_per_hour_atoms;
      if (override.mode === "budgeted_subsidy" && (!perReq || !perHour)) {
        context.addIssue({
          code: "custom",
          path: ["customer_group_overrides", group],
          message:
            "budgeted_subsidy override requires max_loss_per_request_atoms and max_loss_per_hour_atoms",
        });
      }
    }
  });
const adaptiveRoutingExplicitSchema = z
  .object({
    operations: adaptiveRoutingOperationsSchema,
    mode: z.enum(["observe", "active"]),
    execution_policy: z.enum(["route", "protected"]),
    first_content_target_ms: z.number().int().min(1).max(300_000),
    profile: adaptiveRoutingProfileEnum.optional(),
    exploration_rate: z.number().min(0).max(0.2).optional(),
    slow_start_window_ms: z.number().int().min(0).max(600_000).optional(),
    cache_affinity_min_tokens: z.number().int().min(0).max(1_000_000).optional(),
    supplier_reserve_limit: z
      .object({ currency: currencySchema, atoms: atomsSchema })
      .strict()
      .optional(),
    fallback_margin_policy: fallbackMarginPolicySchema.optional(),
    context_window_fallbacks: semanticFallbackListSchema,
    content_policy_fallbacks: semanticFallbackListSchema,
  })
  .strict();
const adaptiveRoutingPresetInputSchema = z
  .object({
    preset: adaptiveRoutingPresetEnum,
    operations: adaptiveRoutingOperationsSchema.optional(),
    mode: z.enum(["observe", "active"]).optional(),
    execution_policy: z.enum(["route", "protected"]).optional(),
    first_content_target_ms: z.number().int().min(1).max(300_000).optional(),
    profile: adaptiveRoutingProfileEnum.optional(),
    exploration_rate: z.number().min(0).max(0.2).optional(),
    slow_start_window_ms: z.number().int().min(0).max(600_000).optional(),
    cache_affinity_min_tokens: z.number().int().min(0).max(1_000_000).optional(),
    supplier_reserve_limit: z
      .object({ currency: currencySchema, atoms: atomsSchema })
      .strict()
      .optional(),
    fallback_margin_policy: fallbackMarginPolicySchema.optional(),
    context_window_fallbacks: semanticFallbackListSchema,
    content_policy_fallbacks: semanticFallbackListSchema,
  })
  .strict()
  .transform(({ preset, ...overrides }) => expandAdaptiveRoutingPreset(preset, overrides));
export const adaptiveRoutingSchema = z.union([
  adaptiveRoutingExplicitSchema,
  adaptiveRoutingPresetInputSchema,
  z.literal(false),
  z.null(),
]) satisfies z.ZodType<AdaptiveRoutingSetting, unknown>;
const rateSchema = z.object({ numerator: atomsSchema, denominator: positiveInteger }).strict();
export const pricingSchema = z
  .object({
    currency: currencySchema,
    rates: z.partialRecord(z.enum(dimensions), rateSchema),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.rates.cache_write_12h_tokens && !value.rates.cache_write_tokens)
      context.addIssue({
        code: "custom",
        message: "12h cache write rates require a total cache write rate",
      });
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
  upstream: z.partialRecord(z.enum(protocols), upstreamParameterPolicySchema).optional(),
}) satisfies z.ZodType<RequestPolicy>;
export const usageSchema = z
  .partialRecord(z.enum(usageAliasTargets), quantityStringSchema)
  .superRefine((usage, context) => {
    try {
      validateUsage(usage);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      context.addIssue({ code: "custom", message: error.message });
    }
  });
