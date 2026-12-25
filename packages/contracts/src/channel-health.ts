import { z } from "zod";
import { atomsSchema, currencySchema } from "./billing.ts";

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
