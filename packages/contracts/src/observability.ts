import { z } from "zod";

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
