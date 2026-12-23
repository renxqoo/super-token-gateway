import { operations } from "@gateway/ai/values";
import { z } from "zod";
import { normalizedEmailSchema, sessionAudienceSchema } from "./auth.ts";
import { atomsSchema, currencySchema, positiveAtomsSchema } from "./billing.ts";
import { boundedHttpUrlSchema } from "./url.ts";

export const asyncTaskOperationSchema = z.enum(["videos", "batches"]);
export const asyncTaskStatusSchema = z.enum([
  "QUEUED",
  "PROCESSING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);
export const asyncTaskFailureCategorySchema = z.enum([
  "UPSTREAM_SYSTEM",
  "TIMEOUT",
  "USER_CANCELLED",
  "CONTENT_POLICY",
  "INVALID_INPUT",
  "UPSTREAM_BILLED",
  "UNKNOWN",
]);
export const asyncTaskRefundEligibilitySchema = z.enum([
  "PENDING",
  "AUTO_REFUNDED",
  "DENIED_USER_CANCELLED",
  "DENIED_POLICY_OR_CLIENT",
  "DENIED_UPSTREAM_BILLED",
  "DENIED_ABUSE_LIMIT",
  "MANUAL_REVIEW",
  "NOT_APPLICABLE",
]);

export const asyncTaskViewSchema = z
  .object({
    id: z.uuid(),
    request_id: z.uuid(),
    charge_id: z.uuid().nullable(),
    organization_id: z.uuid(),
    api_key_id: z.uuid().nullable(),
    channel_id: z.uuid().nullable(),
    channel_key_id: z.uuid().nullable(),
    model_public_id: z.string().min(1).max(150),
    operation: asyncTaskOperationSchema,
    upstream_task_id: z.string().max(256).nullable(),
    status: asyncTaskStatusSchema,
    user_cancelled: z.boolean(),
    upstream_billed: z.boolean(),
    failure_category: asyncTaskFailureCategorySchema.nullable(),
    refund_eligibility: asyncTaskRefundEligibilitySchema,
    refund_tx_id: z.uuid().nullable(),
    result_json: z.record(z.string(), z.unknown()).nullable(),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true }),
    completed_at: z.iso.datetime({ offset: true }).nullable(),
  })
  .strict();

export type AsyncTaskView = z.infer<typeof asyncTaskViewSchema>;

export const asyncTasksQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    status: asyncTaskStatusSchema.optional(),
    operation: asyncTaskOperationSchema.optional(),
    refund_eligibility: asyncTaskRefundEligibilitySchema.optional(),
    model_public_id: z.string().trim().min(1).max(150).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

export const resolveAsyncTaskInputSchema = z
  .object({
    action: z.enum(["REFUND", "DENY", "APPROVE_REFUND", "DENY_REFUND"]),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type ResolveAsyncTaskInput = z.infer<typeof resolveAsyncTaskInputSchema>;

export const inferenceLogAttemptSchema = z
  .object({
    channel_id: z.uuid(),
    channel_key_hint: z.string().max(64).nullable().optional(),
    upstream_model: z.string().min(1).max(200),
    status: z.number().int().min(100).max(599),
    latency_ms: z.number().int().min(0),
    ttft_ms: z.number().int().min(0).nullable().optional(),
    retry_kind: z.string().max(64).nullable().optional(),
    error_code: z.string().max(128).nullable().optional(),
  })
  .strict();

export type InferenceLogAttemptContract = z.infer<typeof inferenceLogAttemptSchema>;

export const inferenceRequestLogViewSchema = z
  .object({
    request_id: z.uuid(),
    started_at: z.iso.datetime({ offset: true }),
    charge_id: z.uuid().nullable(),
    organization_id: z.uuid().nullable(),
    api_key_id: z.uuid().nullable(),
    operation: z.string().min(1).max(64),
    model_public_id: z.string().min(1).max(150),
    channel_id: z.uuid().nullable(),
    http_status: z.number().int().min(100).max(599),
    duration_ms: z.number().int().min(0),
    ttft_ms: z.number().int().min(0).nullable(),
    error_code: z.string().max(128).nullable(),
    error_message: z.string().max(1000).nullable(),
    response_id: z.string().max(256).nullable(),
    app_referer: z.string().max(1024).nullable(),
    app_title: z.string().max(256).nullable(),
    tags: z.array(z.string().max(64)),
    attempts: z.array(inferenceLogAttemptSchema),
  })
  .strict();

export type InferenceRequestLogView = z.infer<typeof inferenceRequestLogViewSchema>;

export const inferenceRequestLogsQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    organization_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
    channel_id: z.uuid().optional(),
    model_public_id: z.string().trim().min(1).max(150).optional(),
    http_status: z.coerce.number().int().min(100).max(599).optional(),
    error_code: z.string().trim().min(1).max(128).optional(),
    request_id: z.uuid().optional(),
    response_id: z.string().trim().min(1).max(256).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_started_at: z.iso.datetime({ offset: true }).optional(),
    before_request_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_started_at === undefined) === (q.before_request_id === undefined), {
    message: "before_started_at and before_request_id must be provided together",
  });

export const channelForcedStatusSchema = z.enum(["NORMAL", "DRAINING", "DISABLED"]);

export const upsertChannelRuntimeOverrideInputSchema = z
  .object({
    forced_status: channelForcedStatusSchema,
    weight_override: z.number().int().min(0).max(100_000).nullable().optional(),
    priority_override: z.number().int().min(0).max(100_000).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();

export type UpsertChannelRuntimeOverrideInput = z.infer<
  typeof upsertChannelRuntimeOverrideInputSchema
>;

export const channelRuntimeOverrideViewSchema = z
  .object({
    channel_id: z.uuid(),
    forced_status: channelForcedStatusSchema,
    weight_override: z.number().int().min(0).nullable(),
    priority_override: z.number().int().nullable(),
    reason: z.string().nullable(),
    expires_at: z.iso.datetime({ offset: true }).nullable(),
    updated_by_user_id: z.uuid().nullable(),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type ChannelRuntimeOverrideView = z.infer<typeof channelRuntimeOverrideViewSchema>;

export const channelHealthEventKindSchema = z.enum([
  "PROBE_OK",
  "PROBE_FAIL",
  "CIRCUIT_OPEN",
  "CIRCUIT_RESET",
  "SOFT_BUDGET_DISABLED",
  "RUNTIME_OVERRIDE",
]);

export const channelHealthEventViewSchema = z
  .object({
    id: z.uuid(),
    channel_id: z.uuid(),
    channel_key_id: z.uuid().nullable(),
    event_type: channelHealthEventKindSchema,
    http_status: z.number().int().min(100).max(599).nullable(),
    latency_ms: z.number().int().min(0).nullable(),
    error_code: z.string().max(128).nullable(),
    detail: z.record(z.string(), z.unknown()),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type ChannelHealthEventView = z.infer<typeof channelHealthEventViewSchema>;

export const channelTestInputSchema = z
  .object({
    channel_key_id: z.uuid().optional(),
    secret: z.string().min(1).max(4096).optional(),
    upstream_model: z.string().trim().min(1).max(200).optional(),
    mode: z.enum(["models", "chat_minimal"]).default("models"),
  })
  .strict();

export const channelTestResultSchema = z
  .object({
    ok: z.boolean(),
    http_status: z.number().int().min(100).max(599).nullable(),
    latency_ms: z.number().int().min(0),
    error_code: z.string().max(128).nullable(),
    error_message: z.string().max(1000).nullable(),
    models_count: z.number().int().min(0).nullable().optional(),
    tested_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type ChannelTestResult = z.infer<typeof channelTestResultSchema>;

export const upstreamBalanceItemSchema = z
  .object({
    currency: currencySchema,
    total: z.string().max(64),
    granted: z.string().max(64).optional(),
    topped_up: z.string().max(64).optional(),
  })
  .strict();

export type UpstreamBalanceItemContract = z.infer<typeof upstreamBalanceItemSchema>;

export const upstreamBalanceSnapshotSchema = z
  .object({
    status: z.enum(["ok", "unsupported", "error"]),
    balances: z.array(upstreamBalanceItemSchema).default([]),
    currency: currencySchema.nullable(),
    balance: z.string().max(64).nullable(),
    checked_at: z.iso.datetime({ offset: true }),
    error_message: z.string().max(500).nullable().optional(),
    raw_detail: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type UpstreamBalanceSnapshotContract = z.infer<typeof upstreamBalanceSnapshotSchema>;

export const fallbackSubsidyPolicySchema = z
  .object({
    enabled: z.boolean().default(false),
    max_subsidy_per_request_atoms: atomsSchema.optional(),
    max_subsidy_per_hour_atoms: atomsSchema.optional(),
  })
  .strict()
  .superRefine((policy, ctx) => {
    if (
      policy.enabled &&
      (!policy.max_subsidy_per_request_atoms || !policy.max_subsidy_per_hour_atoms)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["enabled"],
        message:
          "Enabled fallback_subsidy_policy requires max_subsidy_per_request_atoms and max_subsidy_per_hour_atoms",
      });
    }
  });

export const discoveredUpstreamModelSchema = z
  .object({
    upstream_model_id: z.string().min(1).max(200),
    suggested_public_id: z.string().min(1).max(150),
    display_name: z.string().min(1).max(150),
    provider_family: z.string().min(1).max(64),
    context_window: z.number().int().min(1).max(100_000_000),
    max_output_tokens: z.number().int().min(1).max(10_000_000),
    capabilities: z.array(z.string().min(1).max(64)).max(32),
    already_exists: z.boolean(),
  })
  .strict();

export const modelOnboardingPreviewInputSchema = z
  .object({
    channel_id: z.uuid(),
    upstream_model_ids: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  })
  .strict();

export const modelOnboardingPreviewResponseSchema = z
  .object({
    channel_id: z.uuid(),
    existing: z.number().int().min(0),
    to_create: z.number().int().min(0),
    items: z.array(discoveredUpstreamModelSchema),
  })
  .strict();

export const modelOnboardingApplyItemSchema = z
  .object({
    upstream_model_id: z.string().trim().min(1).max(200),
    public_id: z.string().trim().min(1).max(150),
    display_name: z.string().trim().min(1).max(150),
    provider_family: z.string().trim().min(1).max(64),
    capabilities: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    allowed_operations: z.array(z.enum(operations)).max(32).default([]),
    context_window: z.number().int().min(1).max(100_000_000).default(128_000),
    max_output_tokens: z.number().int().min(1).max(10_000_000).default(8_192),
    priority: z.number().int().min(0).max(100_000).default(100),
    weight: z.number().int().min(0).max(100_000).default(100),
  })
  .strict();

export const modelOnboardingApplyInputSchema = z
  .object({
    channel_id: z.uuid(),
    items: z.array(modelOnboardingApplyItemSchema).min(1).max(500),
  })
  .strict();

export const modelOnboardingApplyResponseSchema = z
  .object({
    created_models: z.number().int().min(0),
    created_routes: z.number().int().min(0),
    skipped_existing: z.number().int().min(0),
  })
  .strict();

export const orgProviderSortSchema = z.enum(["default", "price", "latency", "throughput"]);

export const upsertOrgRoutingPreferencesInputSchema = z
  .object({
    default_provider_sort: orgProviderSortSchema.default("default"),
    allowed_providers: z.array(z.string().trim().min(1).max(120)).max(64).default([]),
    ignored_providers: z.array(z.string().trim().min(1).max(120)).max(64).default([]),
    fallback_models: z.array(z.string().trim().min(1).max(150)).max(16).default([]),
    zdr_only: z.boolean().default(false),
    playground_presets: z.record(z.string().min(1).max(64), z.unknown()).default({}),
  })
  .strict();

export const orgRoutingPreferencesViewSchema = upsertOrgRoutingPreferencesInputSchema.extend({
  organization_id: z.uuid(),
  updated_at: z.iso.datetime({ offset: true }),
});

export type OrgRoutingPreferencesView = z.infer<typeof orgRoutingPreferencesViewSchema>;

export const upsertOrgBillingProfileInputSchema = z
  .object({
    legal_name: z.string().trim().min(1).max(200),
    tax_id: z.string().trim().min(1).max(64).nullable().optional(),
    billing_email: normalizedEmailSchema.nullable().optional(),
    address_line1: z.string().trim().min(1).max(300).nullable().optional(),
    city: z.string().trim().min(1).max(120).nullable().optional(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable()
      .optional(),
  })
  .strict();

export const orgBillingProfileViewSchema = z
  .object({
    organization_id: z.uuid(),
    legal_name: z.string().max(200),
    tax_id: z.string().max(64).nullable(),
    billing_email: z.string().max(254).nullable(),
    address_line1: z.string().max(300).nullable(),
    city: z.string().max(120).nullable(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .nullable(),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type OrgBillingProfileView = z.infer<typeof orgBillingProfileViewSchema>;

export const createMemberAllocationInputSchema = z
  .object({
    user_id: z.uuid(),
    allocated_atoms: positiveAtomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export const updateMemberAllocationInputSchema = z
  .object({
    allocated_atoms: positiveAtomsSchema.optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, {
    message: "At least one allocation field must be provided",
  });

export const batchMemberAllocationsInputSchema = z
  .object({
    items: z.array(createMemberAllocationInputSchema).min(1).max(200),
  })
  .strict();

export const memberAllocationViewSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    user_id: z.uuid(),
    currency: currencySchema,
    allocated_atoms: positiveAtomsSchema,
    spent_atoms: atomsSchema,
    remaining_atoms: atomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable(),
    revoked_at: z.iso.datetime({ offset: true }).nullable(),
    revoked_by_user_id: z.uuid().nullable(),
    reason: z.string().nullable(),
    allocation_version: atomsSchema,
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type MemberAllocationView = z.infer<typeof memberAllocationViewSchema>;

export const alertRuleKindSchema = z.enum(["LOW_BALANCE", "DAILY_SPEND", "ERROR_RATE"]);
export const alertDeliveryChannelSchema = z.enum(["WEBHOOK", "EMAIL"]);
export const alertDeliveryStatusSchema = z.enum(["PENDING", "DELIVERED", "FAILED"]);

export const createAlertRuleInputSchema = z
  .object({
    kind: alertRuleKindSchema,
    threshold_atoms: atomsSchema,
    webhook_url: boundedHttpUrlSchema(2048).nullable().optional(),
    notify_email: normalizedEmailSchema.nullable().optional(),
    cooldown_seconds: z.number().int().min(60).max(604_800).default(3600),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (!rule.webhook_url && !rule.notify_email) {
      ctx.addIssue({
        code: "custom",
        path: ["webhook_url"],
        message: "Alert rule requires webhook_url or notify_email",
      });
    }
    if (rule.kind === "ERROR_RATE" && BigInt(rule.threshold_atoms) > 10_000n) {
      ctx.addIssue({
        code: "custom",
        path: ["threshold_atoms"],
        message: "ERROR_RATE threshold_atoms is stored in bps and cannot exceed 10000",
      });
    }
  });

export const updateAlertRuleInputSchema = z
  .object({
    threshold_atoms: atomsSchema.optional(),
    webhook_url: boundedHttpUrlSchema(2048).nullable().optional(),
    notify_email: normalizedEmailSchema.nullable().optional(),
    cooldown_seconds: z.number().int().min(60).max(604_800).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const alertRuleViewSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    kind: alertRuleKindSchema,
    threshold_atoms: atomsSchema,
    webhook_url: boundedHttpUrlSchema(2048).nullable(),
    notify_email: z.string().max(254).nullable(),
    cooldown_seconds: z.number().int().min(60).max(604_800),
    enabled: z.boolean(),
    last_triggered_at: z.iso.datetime({ offset: true }).nullable(),
    created_at: z.iso.datetime({ offset: true }),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type AlertRuleView = z.infer<typeof alertRuleViewSchema>;

export const alertDeliveryViewSchema = z
  .object({
    id: z.uuid(),
    rule_id: z.uuid(),
    organization_id: z.uuid(),
    channel: alertDeliveryChannelSchema,
    status: alertDeliveryStatusSchema,
    payload: z.record(z.string(), z.unknown()),
    attempts: z.number().int().min(0),
    next_attempt_at: z.iso.datetime({ offset: true }),
    last_http_status: z.number().int().min(100).max(599).nullable(),
    last_error: z.string().nullable(),
    created_at: z.iso.datetime({ offset: true }),
    delivered_at: z.iso.datetime({ offset: true }).nullable(),
  })
  .strict();

export type AlertDeliveryView = z.infer<typeof alertDeliveryViewSchema>;

export const usageMonitorRuleCodeSchema = z.enum([
  "SPEND_SPIKE",
  "ERROR_BURST",
  "HIGH_REJECT_RATE",
  "KEY_ABUSE",
  "IP_BLOCK_BURST",
]);
export const usageMonitorSeveritySchema = z.enum(["INFO", "WARN", "CRITICAL"]);
export const usageMonitorStatusSchema = z.enum(["OPEN", "ACKNOWLEDGED", "RESOLVED"]);

export const usageMonitorFindingViewSchema = z
  .object({
    id: z.uuid(),
    organization_id: z.uuid(),
    api_key_id: z.uuid().nullable(),
    rule_code: usageMonitorRuleCodeSchema,
    severity: usageMonitorSeveritySchema,
    status: usageMonitorStatusSchema,
    window_start: z.iso.datetime({ offset: true }),
    window_end: z.iso.datetime({ offset: true }),
    metrics: z.record(z.string(), z.unknown()),
    resolved_by_user_id: z.uuid().nullable(),
    resolved_at: z.iso.datetime({ offset: true }).nullable(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type UsageMonitorFindingView = z.infer<typeof usageMonitorFindingViewSchema>;

export const usageMonitorFindingsQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    status: usageMonitorStatusSchema.optional(),
    rule_code: usageMonitorRuleCodeSchema.optional(),
    severity: usageMonitorSeveritySchema.optional(),
    include_internal: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

export const updateUsageMonitorFindingInputSchema = z
  .object({
    status: z.enum(["ACKNOWLEDGED", "RESOLVED"]),
  })
  .strict();

export const updateProfilePasswordInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    current_password: z.string().min(1).max(128).optional(),
    new_password: z.string().min(8).max(128).optional(),
    revoke_other_sessions: z.boolean().default(false),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.name === undefined && input.new_password === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "Provide name or new_password to update",
      });
    }
    if (input.new_password !== undefined && !input.current_password) {
      ctx.addIssue({
        code: "custom",
        path: ["current_password"],
        message: "current_password is required when changing password",
      });
    }
  });

export type UpdateProfilePasswordInput = z.infer<typeof updateProfilePasswordInputSchema>;

export const sessionViewSchema = z
  .object({
    id: z.uuid(),
    audience: sessionAudienceSchema,
    ip: z.string().max(128).nullable(),
    user_agent: z.string().max(1024).nullable(),
    current: z.boolean(),
    expires_at: z.iso.datetime({ offset: true }),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type SessionView = z.infer<typeof sessionViewSchema>;
