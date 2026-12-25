import { assertSafeRelativePath } from "@gateway/ai/values";
import { z } from "zod";
import { atomsSchema, currencySchema } from "./billing.ts";
import { hasControlChar, headerNameSchema, headerValueSchema } from "./url.ts";

export const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
export const DEFAULT_FIRST_CONTENT_TIMEOUT_MS = 60_000;
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 60_000;
export const DEFAULT_TOTAL_FIRST_CONTENT_BUDGET_MS = 120_000;
export const DEFAULT_CACHE_TTL_MS = 15 * 60_000;
export const DEFAULT_EXTENDED_CACHE_TTL_MS = 59 * 60_000 + 45_000;
export const DEFAULT_MIN_CACHE_TOKENS = 1_024;
export const DEFAULT_CACHE_AFFINITY_MIN_TOKENS = 4_096;
export const DEFAULT_CACHE_RETRY_MIN_INPUT_TOKENS = 16_000;
export const DEFAULT_CACHE_RETRY_MAX_WAIT_MS = 2_000;
export const DEFAULT_AMBIGUOUS_RETRY_MAX_INPUT_TOKENS = 32_000;
export const DEFAULT_AUTH_QUARANTINE_MS = 5 * 60_000;
export const DEFAULT_QUOTA_QUARANTINE_MS = 5 * 60_000;
export const DEFAULT_KEY_COOLDOWN_MS = 30_000;
export const DEFAULT_PROBE_INTERVAL_MS = 30_000;
export const DEFAULT_SLOW_START_WINDOW_MS = 60_000;
export const DEFAULT_EXPLORATION_RATE = 0.02;
export const DEFAULT_CHANNEL_HEALTH_RETENTION_DAYS = 30;

function isSafeBalanceProbePath(value: string): boolean {
  if (hasControlChar(value)) return false;
  try {
    assertSafeRelativePath(value);
    return true;
  } catch {
    return false;
  }
}

export const channelBalanceProbeConfigSchema = z
  .object({
    path: z
      .string()
      .refine((v) => !hasControlChar(v), "Invalid relative balance_probe path")
      .pipe(
        z
          .string()
          .trim()
          .min(1)
          .max(256)
          .refine(isSafeBalanceProbePath, "Invalid relative balance_probe path"),
      ),
    format: z.enum(["deepseek", "openrouter", "moonshot", "siliconflow", "oneapi"]).optional(),
    currency: currencySchema.optional(),
    origin_relative: z.boolean().optional(),
    user_id: z
      .string()
      .refine((v) => !hasControlChar(v), "Invalid user_id header value")
      .pipe(z.string().trim().min(1).max(128))
      .optional(),
  })
  .strict();

export type ChannelBalanceProbeConfig = z.infer<typeof channelBalanceProbeConfigSchema>;

export const channelTimeoutsSchema = z
  .object({
    connect_timeout_ms: z.number().int().min(100).max(60_000).optional(),
    first_content_timeout_ms: z.number().int().min(1_000).max(1_800_000).optional(),
    stream_idle_timeout_ms: z.number().int().min(1_000).max(1_800_000).optional(),
  })
  .strict();

export const channelCacheAffinitySchema = z
  .object({
    cache_ttl_ms: z.number().int().min(10_000).max(86_400_000).optional(),
    extended_cache_ttl_ms: z.number().int().min(10_000).max(86_400_000).optional(),
    min_cache_tokens: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

export const channelHealthProbeConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    interval_ms: z.number().int().min(5_000).max(3_600_000).optional(),
    mode: z.enum(["models", "chat_minimal"]).optional(),
    upstream_model: z.string().trim().min(1).max(200).optional(),
    stream: z.boolean().optional(),
    samples: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
    success_threshold: z.number().int().min(1).max(10).optional(),
    timeout_ms: z.number().int().min(500).max(30_000).optional(),
  })
  .strict();

export const channelQuarantineConfigSchema = z
  .object({
    auth_error_ms: z.number().int().min(5_000).max(86_400_000).optional(),
    quota_depleted_ms: z.number().int().min(5_000).max(86_400_000).optional(),
    key_cooldown_ms: z.number().int().min(1_000).max(3_600_000).optional(),
  })
  .strict();

export const channelRoutingPolicySchema = z
  .object({
    zdr: z.boolean().optional(),
    region: z.string().trim().min(1).max(64).optional(),
    extra_headers: z.record(headerNameSchema, headerValueSchema).optional(),
    data_collection: z.enum(["allow", "deny"]).optional(),
    quantization: z.string().trim().min(1).max(64).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    tpm_limit: z.number().int().min(1).max(9_007_199_254_740_991).optional(),
    timeouts: channelTimeoutsSchema.optional(),
    cache_affinity: channelCacheAffinitySchema.optional(),
    health_probe: channelHealthProbeConfigSchema.optional(),
    quarantine: channelQuarantineConfigSchema.optional(),
    balance_probe: channelBalanceProbeConfigSchema.optional(),
  })
  .strict();

export type ChannelRoutingPolicy = z.infer<typeof channelRoutingPolicySchema>;

export const cache429InPlaceRetrySchema = z
  .object({
    enabled: z.boolean().optional(),
    min_input_tokens: z.number().int().min(0).max(1_000_000).optional(),
    max_wait_ms: z.number().int().min(100).max(10_000).optional(),
  })
  .strict();

export const routeRetryPolicySchema = z
  .object({
    max_attempts: z.number().int().min(1).max(10).optional(),
    retry_on_ambiguous: z.boolean().optional(),
    connect_timeout_ms: z.number().int().min(100).max(60_000).optional(),
    first_content_timeout_ms: z.number().int().min(100).max(1_800_000).optional(),
    stream_idle_timeout_ms: z.number().int().min(1_000).max(1_800_000).optional(),
    total_first_content_budget_ms: z.number().int().min(1_000).max(1_800_000).optional(),
    allow_final_attempt_no_abort: z.boolean().optional(),
    ambiguous_retry_max_input_tokens: z.number().int().min(0).max(10_000_000).optional(),
    ambiguous_retry_max_cost_atoms: atomsSchema.optional(),
    cache_429_in_place_retry: cache429InPlaceRetrySchema.optional(),
  })
  .strict();

export type RouteRetryPolicyContract = z.infer<typeof routeRetryPolicySchema>;
