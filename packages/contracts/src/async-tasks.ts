import { z } from "zod";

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
    action: z.enum(["REFUND", "DENY"]),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type ResolveAsyncTaskInput = z.infer<typeof resolveAsyncTaskInputSchema>;
