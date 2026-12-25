import { z } from "zod";
import { normalizedEmailSchema } from "./auth.ts";
import { atomsSchema, queryBooleanSchema } from "./billing.ts";
import { boundedHttpUrlSchema } from "./url.ts";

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
  .strict()
  .superRefine((input, ctx) => {
    if (Object.keys(input).length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "At least one alert rule field must be provided",
      });
    }
    if (input.webhook_url === null && input.notify_email === null) {
      ctx.addIssue({
        code: "custom",
        path: ["webhook_url"],
        message: "Alert rule cannot clear both webhook_url and notify_email",
      });
    }
  });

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
    include_internal: queryBooleanSchema.optional(),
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
