import { z } from "zod";
import { CHANNEL_FAILURE_KINDS, NON_CHANNEL_FAILURE_KINDS } from "@gateway/kernel";
import { atomsSchema } from "./billing.ts";
import { headerNameSchema, headerValueSchema } from "./provider-rule-schemas.ts";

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
  })
  .passthrough();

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

export const CHANNEL_RUNTIME_OVERRIDE_MODES = ["NORMAL", "DRAINED", "DEWEIGHTED"] as const;
export type ChannelRuntimeOverrideMode = (typeof CHANNEL_RUNTIME_OVERRIDE_MODES)[number];

export const channelRuntimeOverrideInputSchema = z
  .object({
    mode: z.enum(CHANNEL_RUNTIME_OVERRIDE_MODES),
    weight_factor: z.number().min(0.0001).max(1).multipleOf(0.0001).optional(),
    reason: z.string().trim().max(500).nullable().optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode === "DEWEIGHTED" && value.weight_factor === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["weight_factor"],
        message: "DEWEIGHTED mode requires weight_factor",
      });
    }
  });

export type ChannelRuntimeOverrideInput = z.infer<typeof channelRuntimeOverrideInputSchema>;

export const CHANNEL_HEALTH_EVENT_TYPES = [
  "CIRCUIT_OPEN",
  "CIRCUIT_HALF_OPEN",
  "CIRCUIT_SLOW_START",
  "CIRCUIT_CLOSED",
  "RATE_LIMIT_COOLDOWN",
  "KEY_COOLDOWN",
  "QUOTA_QUARANTINE",
  "AUTH_QUARANTINE",
  "PROBE_SUCCEEDED",
  "PROBE_FAILED",
  "MANUAL_RESET",
  "MANUAL_OVERRIDE",
  "SOFT_BUDGET_WARN",
  "SOFT_BUDGET_DISABLED",
] as const;

export type ChannelHealthEventType = (typeof CHANNEL_HEALTH_EVENT_TYPES)[number];

export const CHANNEL_HEALTH_EVENT_SEVERITIES = ["info", "warn", "critical"] as const;
export type ChannelHealthEventSeverity = (typeof CHANNEL_HEALTH_EVENT_SEVERITIES)[number];

export const ALL_REQUEST_FAILURE_KINDS = [
  ...CHANNEL_FAILURE_KINDS,
  ...NON_CHANNEL_FAILURE_KINDS,
] as const;

export const channelHealthSummaryQuerySchema = z.object({
  window: z.enum(["15m", "1h", "6h", "24h", "7d"]).default("1h"),
  channel_id: z.uuid().optional(),
  model: z.string().min(1).max(150).optional(),
  node_id: z.string().min(1).max(128).optional(),
});

export const channelHealthTimeseriesQuerySchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  window: z.enum(["15m", "1h", "6h", "24h", "7d"]).optional(),
  granularity: z.enum(["minute", "hour"]).default("minute"),
  channel_id: z.uuid().optional(),
  model: z.string().min(1).max(150).optional(),
  node_id: z.string().min(1).max(128).optional(),
});

export const channelHealthEventsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    channel_id: z.uuid().optional(),
    event_type: z.enum(CHANNEL_HEALTH_EVENT_TYPES).optional(),
    severity: z.enum(CHANNEL_HEALTH_EVENT_SEVERITIES).optional(),
    before_occurred_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .refine((q) => (q.before_occurred_at === undefined) === (q.before_id === undefined), {
    message: "before_occurred_at and before_id must be provided together",
  });
