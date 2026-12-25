import {
  modelDefaultMaxConcurrencySchema,
  modelDefaultRpmLimitSchema,
  modelDefaultTpmLimitSchema,
} from "./risk-control.ts";
import { operations } from "@gateway/ai/values";
import { z } from "zod";
import { atomsSchema, currencySchema, settlementCurrencySchema } from "./billing.ts";
import { fallbackSubsidyPolicySchema, upstreamBalanceSnapshotSchema } from "./channel-health.ts";
import { requestPolicySchema } from "./public.ts";
import { channelRoutingPolicySchema, routeRetryPolicySchema } from "./routing-health.ts";
import { boundedHttpUrlSchema, providerNameSchema } from "./url.ts";

export const channelSoftBudgetWindowSchema = z.enum(["DAILY", "MONTHLY"]);
export const pricingSourceSchema = z.enum(["MANUAL", "SYNC"]);
export const pricingSyncProviderSchema = z.enum(["openrouter", "litellm"]);
export const routingStrategySchema = z.enum(["cost", "latency", "throughput", "priority"]);

export const ratePerMillionStringSchema = z
  .string()
  .regex(
    /^(?:(?:0|[1-9][0-9]{0,37})(?:\.[0-9]{1,18})?|(?:0|[1-9][0-9]{0,37})\/[1-9][0-9]{0,37})$/,
    "Expected a non-negative decimal or exact rational per-1M rate string",
  );

export const modelPricingRatesSchema = z
  .object({
    input: ratePerMillionStringSchema.optional(),
    output: ratePerMillionStringSchema.optional(),
    cache_read: ratePerMillionStringSchema.optional(),
    cache_write_5m: ratePerMillionStringSchema.optional(),
    cache_write_1h: ratePerMillionStringSchema.optional(),
    reasoning: ratePerMillionStringSchema.optional(),
    image: ratePerMillionStringSchema.optional(),
  })
  .strict();

export type ModelPricingRates = z.infer<typeof modelPricingRatesSchema>;

export const createChannelInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    provider_preset: providerNameSchema,
    base_url: boundedHttpUrlSchema(1000),
    routing_policy: channelRoutingPolicySchema.optional(),
    cost_multiplier_bps: z.number().int().min(1).max(1_000_000).default(10_000),
    soft_budget_usd_atoms: atomsSchema.nullable().optional(),
    soft_budget_currency: currencySchema.default("USD"),
    soft_budget_window: channelSoftBudgetWindowSchema.nullable().optional(),
    priority: z.number().int().min(0).max(100_000).default(100),
    weight: z.number().int().min(0).max(100_000).default(100),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (
      input.soft_budget_usd_atoms !== undefined &&
      input.soft_budget_usd_atoms !== null &&
      !input.soft_budget_window
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["soft_budget_window"],
        message: "soft_budget_window is required when soft_budget_usd_atoms is set",
      });
    }
  });

export type CreateChannelInput = z.infer<typeof createChannelInputSchema>;

export const updateChannelInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    provider_preset: providerNameSchema.optional(),
    base_url: boundedHttpUrlSchema(1000).optional(),
    routing_policy: channelRoutingPolicySchema.optional(),
    cost_multiplier_bps: z.number().int().min(1).max(1_000_000).optional(),
    soft_budget_usd_atoms: atomsSchema.nullable().optional(),
    soft_budget_currency: currencySchema.optional(),
    soft_budget_window: channelSoftBudgetWindowSchema.nullable().optional(),
    priority: z.number().int().min(0).max(100_000).optional(),
    weight: z.number().int().min(0).max(100_000).optional(),
    enabled: z.boolean().optional(),
    auto_disabled_reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (Object.keys(input).length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "At least one channel field must be provided",
      });
    }
    if (
      input.soft_budget_usd_atoms !== undefined &&
      input.soft_budget_usd_atoms !== null &&
      input.soft_budget_window === null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["soft_budget_window"],
        message: "soft_budget_window cannot be cleared while soft_budget_usd_atoms is set",
      });
    }
  });

export type UpdateChannelInput = z.infer<typeof updateChannelInputSchema>;

export const channelSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(120),
    provider_preset: providerNameSchema,
    base_url: boundedHttpUrlSchema(1000),
    routing_policy: channelRoutingPolicySchema,
    cost_multiplier_bps: z.number().int().min(1),
    soft_budget_usd_atoms: atomsSchema.nullable(),
    soft_budget_currency: currencySchema.optional(),
    soft_budget_window: channelSoftBudgetWindowSchema.nullable(),
    upstream_balance_snapshot: upstreamBalanceSnapshotSchema.nullable().optional(),
    priority: z.number().int(),
    weight: z.number().int().min(0),
    enabled: z.boolean(),
    auto_disabled_reason: z.string().nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type ChannelView = z.infer<typeof channelSchema>;

export const createChannelKeyInputSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    secret: z.string().min(1).max(4096),
    weight: z.number().int().min(0).max(100_000).default(100),
    enabled: z.boolean().default(true),
  })
  .strict();

export type CreateChannelKeyInput = z.infer<typeof createChannelKeyInputSchema>;

export const updateChannelKeyInputSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    secret: z.string().min(1).max(4096).optional(),
    weight: z.number().int().min(0).max(100_000).optional(),
    enabled: z.boolean().optional(),
    clear_cooldown: z.boolean().optional(),
  })
  .strict();

export const channelKeySchema = z
  .object({
    id: z.uuid(),
    channel_id: z.uuid(),
    label: z.string().min(1).max(120),
    secret_hint: z.string().min(1).max(64),
    weight: z.number().int().min(0),
    enabled: z.boolean(),
    cooldown_until: z.iso.datetime({ offset: true }).nullable(),
    consecutive_failures: z.number().int().min(0),
    last_error_code: z.string().nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type ChannelKeyView = z.infer<typeof channelKeySchema>;

export const createModelInputSchema = z
  .object({
    public_id: z.string().trim().min(1).max(150),
    display_name: z.string().trim().min(1).max(150),
    provider_family: z.string().trim().min(1).max(64),
    capabilities: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    allowed_operations: z.array(z.enum(operations)).max(32).default([]),
    context_window: z.number().int().min(1).max(100_000_000).default(128_000),
    max_output_tokens: z.number().int().min(1).max(10_000_000).default(8_192),
    default_rpm_limit: modelDefaultRpmLimitSchema.optional(),
    default_tpm_limit: modelDefaultTpmLimitSchema.optional(),
    default_max_concurrency: modelDefaultMaxConcurrencySchema.optional(),
    enabled: z.boolean().default(true),
  })
  .strict();

export type CreateModelInput = z.infer<typeof createModelInputSchema>;

export const updateModelInputSchema = z
  .object({
    display_name: z.string().trim().min(1).max(150).optional(),
    provider_family: z.string().trim().min(1).max(64).optional(),
    capabilities: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    allowed_operations: z.array(z.enum(operations)).max(32).optional(),
    context_window: z.number().int().min(1).max(100_000_000).optional(),
    max_output_tokens: z.number().int().min(1).max(10_000_000).optional(),
    default_rpm_limit: modelDefaultRpmLimitSchema.optional(),
    default_tpm_limit: modelDefaultTpmLimitSchema.optional(),
    default_max_concurrency: modelDefaultMaxConcurrencySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, {
    message: "At least one model field must be provided",
  });

export const modelSchema = z
  .object({
    id: z.uuid(),
    public_id: z.string().min(1).max(150),
    display_name: z.string().min(1).max(150),
    provider_family: z.string().min(1).max(64),
    capabilities: z.array(z.string()),
    allowed_operations: z.array(z.string()).optional(),
    context_window: z.number().int().min(1),
    max_output_tokens: z.number().int().min(1),
    default_rpm_limit: z.number().int().min(1).nullable().optional(),
    default_tpm_limit: z.number().int().min(1).nullable().optional(),
    default_max_concurrency: z.number().int().min(1).nullable().optional(),
    enabled: z.boolean(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type ModelView = z.infer<typeof modelSchema>;

export const createModelRouteInputSchema = z
  .object({
    model_id: z.uuid(),
    channel_id: z.uuid(),
    upstream_model_id: z.string().trim().min(1).max(200),
    operations: z.array(z.enum(operations)).max(32).default([]),
    request_policy: requestPolicySchema.optional(),
    retry_policy: routeRetryPolicySchema.optional(),
    fallback_subsidy_policy: fallbackSubsidyPolicySchema.optional(),
    priority: z.number().int().min(0).max(100_000).default(100),
    weight: z.number().int().min(0).max(100_000).default(100),
    enabled: z.boolean().default(true),
  })
  .strict();

export type CreateModelRouteInput = z.infer<typeof createModelRouteInputSchema>;

export const updateModelRouteInputSchema = z
  .object({
    upstream_model_id: z.string().trim().min(1).max(200).optional(),
    operations: z.array(z.enum(operations)).max(32).optional(),
    request_policy: requestPolicySchema.optional(),
    retry_policy: routeRetryPolicySchema.optional(),
    fallback_subsidy_policy: fallbackSubsidyPolicySchema.optional(),
    priority: z.number().int().min(0).max(100_000).optional(),
    weight: z.number().int().min(0).max(100_000).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, {
    message: "At least one route field must be provided",
  });

export const modelRouteSchema = z
  .object({
    id: z.uuid(),
    model_id: z.uuid(),
    channel_id: z.uuid(),
    upstream_model_id: z.string().min(1).max(200),
    operations: z.array(z.string()).optional(),
    request_policy: z.record(z.string(), z.unknown()).optional(),
    retry_policy: z.record(z.string(), z.unknown()).optional(),
    fallback_subsidy_policy: z.record(z.string(), z.unknown()).optional(),
    priority: z.number().int(),
    weight: z.number().int().min(0),
    enabled: z.boolean(),
  })
  .strict();

export type ModelRouteView = z.infer<typeof modelRouteSchema>;

export const pricingSyncDiffStatusSchema = z.enum(["added", "updated", "unchanged", "skipped"]);

export const pricingSyncPreviewInputSchema = z
  .object({
    source: pricingSyncProviderSchema,
    catalog_url: boundedHttpUrlSchema(1000).optional(),
    markup_bps: z.number().int().min(0).max(1_000_000).default(0),
    model_ids: z.array(z.string().trim().min(1).max(150)).max(500).optional(),
  })
  .strict();

export type PricingSyncPreviewInput = z.infer<typeof pricingSyncPreviewInputSchema>;

export const pricingSyncDiffItemSchema = z
  .object({
    public_id: z.string().min(1).max(200),
    model_id: z.uuid().nullable(),
    status: pricingSyncDiffStatusSchema,
    reason: z.string().max(256).optional(),
    current_supplier_rates_usd: modelPricingRatesSchema.nullable(),
    proposed_supplier_rates_usd: modelPricingRatesSchema.nullable(),
    proposed_customer_rates_usd: modelPricingRatesSchema.nullable(),
    context_window: z.number().int().min(1).optional(),
    max_output_tokens: z.number().int().min(1).optional(),
  })
  .strict();

export type PricingSyncDiffItem = z.infer<typeof pricingSyncDiffItemSchema>;

export const pricingSyncPreviewResponseSchema = z
  .object({
    source: pricingSyncProviderSchema,
    fetched_at: z.iso.datetime({ offset: true }),
    summary: z
      .object({
        added: z.number().int().min(0),
        updated: z.number().int().min(0),
        unchanged: z.number().int().min(0),
        skipped: z.number().int().min(0),
      })
      .strict(),
    items: z.array(pricingSyncDiffItemSchema),
  })
  .strict();

export type PricingSyncPreviewResponse = z.infer<typeof pricingSyncPreviewResponseSchema>;

export const pricingSyncApplyInputSchema = z
  .object({
    source: pricingSyncProviderSchema,
    effective_from: z.iso.datetime({ offset: true }).optional(),
    markup_bps: z.number().int().min(0).max(1_000_000).default(0),
    entries: z
      .array(
        z
          .object({
            model_id: z.uuid(),
            supplier_rates_usd: modelPricingRatesSchema,
            customer_rates_usd: modelPricingRatesSchema,
            customer_rates_points: modelPricingRatesSchema.nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict();

export type PricingSyncApplyInput = z.infer<typeof pricingSyncApplyInputSchema>;

export const quickstartModelSeedSchema = z
  .object({
    public_id: z.string().trim().min(1).max(150),
    upstream_model_id: z.string().trim().min(1).max(200),
    display_name: z.string().trim().min(1).max(150).optional(),
    supplier_rates_usd: modelPricingRatesSchema.optional(),
    customer_rates_usd: modelPricingRatesSchema.optional(),
  })
  .strict();

export const quickstartBootstrapInputSchema = z
  .object({
    channel_name: z.string().trim().min(1).max(120),
    provider_preset: providerNameSchema,
    base_url: boundedHttpUrlSchema(1000).optional(),
    api_key: z.string().min(1).max(4096),
    key_label: z.string().trim().min(1).max(120).default("primary"),
    models: z.array(quickstartModelSeedSchema).min(1).max(50),
    create_demo_api_key: z.boolean().default(true),
    default_settlement_currency: settlementCurrencySchema.optional(),
  })
  .strict();

export type QuickstartBootstrapInput = z.infer<typeof quickstartBootstrapInputSchema>;

export const quickstartBootstrapResponseSchema = z
  .object({
    channel: channelSchema,
    channel_key: channelKeySchema,
    models: z.array(modelSchema),
    routes: z.array(modelRouteSchema),
    demo_api_key: z
      .object({
        id: z.uuid(),
        key_prefix: z.string().min(1).max(32),
        secret_key: z.string().min(1),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type QuickstartBootstrapResponse = z.infer<typeof quickstartBootstrapResponseSchema>;
