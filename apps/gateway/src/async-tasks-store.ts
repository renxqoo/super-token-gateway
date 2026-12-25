import type { AttrValue, Usage } from "@gateway/ai/values";
import type { AsyncTaskRecord } from "@gateway/billing";
import { customerAsyncTaskResult } from "@gateway/contracts";
import type { AsyncTaskRefundEligibility, AsyncTaskStatus } from "@gateway/db";
import type { SQL } from "bun";

export type AsyncTaskRequestPricingContext = {
  readonly attrs?: Record<string, AttrValue> | undefined;
  readonly requestMetrics?: Record<string, string> | undefined;
  readonly requestCustomMetrics?: Record<string, string> | undefined;
};

export type GatewayAsyncTaskRecord = AsyncTaskRecord & {
  readonly request_pricing_context?: AsyncTaskRequestPricingContext | null | undefined;
};

export type RawAsyncTaskRow = Omit<
  GatewayAsyncTaskRecord,
  "result_json" | "request_pricing_context"
> & {
  result_json: Record<string, unknown> | string | null;
  request_pricing_context?:
    AsyncTaskRequestPricingContext | Record<string, unknown> | string | null | undefined;
};

export const ASYNC_TASK_COLUMNS = `
  id, request_id, charge_id, organization_id, api_key_id,
  channel_id, channel_key_id, model_public_id, operation,
  upstream_task_id, status, user_cancelled, upstream_billed,
  failure_category, refund_eligibility, refund_tx_id, result_json,
  request_pricing_context,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
  to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
`;

export function expandAsyncTaskColumns(strings: TemplateStringsArray): TemplateStringsArray {
  const expanded = strings.map((part) =>
    part.replaceAll("__ASYNC_TASK_COLS__", ASYNC_TASK_COLUMNS),
  );
  Object.defineProperty(expanded, "raw", {
    value: Object.freeze([...expanded]),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return Object.freeze(expanded) as unknown as TemplateStringsArray;
}

export function queryAsyncTaskRows(
  db: SQL,
): (strings: TemplateStringsArray, ...params: unknown[]) => Promise<RawAsyncTaskRow[]> {
  return (strings: TemplateStringsArray, ...params: unknown[]) =>
    db<RawAsyncTaskRow[]>(expandAsyncTaskColumns(strings), ...params);
}

export function parseJsonObject(
  raw: Record<string, unknown> | string | null | undefined,
): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}

export function sanitizeAttrsRecord(raw: unknown): Record<string, AttrValue> {
  const out: Record<string, AttrValue> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
    }
  }
  return out;
}

export function sanitizeStringRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

const NON_NEG_DEC_RE = /^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
const CALIBRATION_USAGE_DIMS = [
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "reasoning_tokens",
  "images",
  "audio_seconds",
  "characters",
] as const;

function parseNonNegDecimalString(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return String(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (NON_NEG_DEC_RE.test(trimmed)) return trimmed;
  }
  return undefined;
}

export function extractCalibrationUsage(rawBody: Record<string, unknown>): Usage {
  const usage: Usage = { requests: "1" };
  const rawUsage = parseJsonObject(rawBody.usage as Record<string, unknown> | null | undefined);
  const videoSec = parseNonNegDecimalString(
    rawBody.seconds ?? rawBody.duration ?? rawUsage?.video_seconds,
  );
  if (videoSec !== undefined) usage.video_seconds = videoSec;
  if (rawUsage) {
    for (const dim of CALIBRATION_USAGE_DIMS) {
      const parsed = parseNonNegDecimalString(rawUsage[dim]);
      if (parsed !== undefined) usage[dim] = parsed;
    }
  }
  return usage;
}

export function normalizeAsyncTaskRecord(row: RawAsyncTaskRow): GatewayAsyncTaskRecord {
  const resultJson = parseJsonObject(row.result_json);
  const pricingCtx = parseJsonObject(
    row.request_pricing_context as Record<string, unknown> | string | null | undefined,
  ) as AsyncTaskRequestPricingContext | null;
  return {
    ...row,
    result_json: resultJson,
    request_pricing_context: pricingCtx,
  };
}

export type PublicAsyncTaskView = {
  readonly id: string;
  readonly object: "video.task";
  readonly request_id: string;
  readonly charge_id: string | null;
  readonly model: string;
  readonly operation: AsyncTaskRecord["operation"];
  readonly status: AsyncTaskStatus;
  readonly user_cancelled: boolean;
  readonly upstream_billed: boolean;
  readonly failure_category: AsyncTaskRecord["failure_category"];
  readonly refund_eligibility: AsyncTaskRefundEligibility;
  readonly refund_tx_id: string | null;
  readonly result: unknown;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
};

export function formatPublicAsyncTask(task: AsyncTaskRecord): PublicAsyncTaskView {
  return {
    id: `task_${task.id}`,
    object: "video.task",
    request_id: task.request_id,
    charge_id: task.charge_id,
    model: task.model_public_id,
    operation: task.operation,
    status: task.status,
    user_cancelled: task.user_cancelled,
    upstream_billed: task.upstream_billed,
    failure_category: task.failure_category,
    refund_eligibility: task.refund_eligibility,
    refund_tx_id: task.refund_tx_id,
    result: customerAsyncTaskResult(task.status, task.result_json),
    created_at: task.created_at,
    updated_at: task.updated_at,
    completed_at: task.completed_at,
  };
}

export async function updateAsyncTaskChargeId(
  db: SQL,
  taskId: string,
  chargeId: string,
): Promise<void> {
  if (typeof (db as unknown) !== "function") return;
  await db`
    UPDATE public.async_tasks
    SET charge_id = ${chargeId}::uuid, updated_at = now()
    WHERE id = ${taskId}::uuid
  `;
}

export async function persistVideoAsyncTask(
  db: SQL,
  input: {
    readonly taskUuid: string;
    readonly requestId: string;
    readonly chargeId: string | null;
    readonly organizationId: string;
    readonly apiKeyId: string | null;
    readonly channelId: string | null;
    readonly channelKeyId: string | null;
    readonly modelPublicId: string;
    readonly upstreamTaskId: string;
    readonly status: AsyncTaskStatus;
    readonly resultJson: Record<string, unknown>;
    readonly requestPricingContext?: AsyncTaskRequestPricingContext | null | undefined;
    readonly nowIso: string;
  },
): Promise<GatewayAsyncTaskRecord> {
  const isTerminal =
    input.status === "SUCCEEDED" || input.status === "FAILED" || input.status === "CANCELLED";
  const refundEligibility: AsyncTaskRefundEligibility =
    input.status === "SUCCEEDED" ? "NOT_APPLICABLE" : "PENDING";
  const completedAt = isTerminal ? input.nowIso : null;
  const pricingCtx = input.requestPricingContext ?? null;

  if (typeof (db as unknown) !== "function") {
    return {
      id: input.taskUuid,
      request_id: input.requestId,
      charge_id: input.chargeId,
      organization_id: input.organizationId,
      api_key_id: input.apiKeyId,
      channel_id: input.channelId,
      channel_key_id: input.channelKeyId,
      model_public_id: input.modelPublicId,
      operation: "videos",
      upstream_task_id: input.upstreamTaskId,
      status: input.status,
      user_cancelled: false,
      upstream_billed: false,
      failure_category: null,
      refund_eligibility: refundEligibility,
      refund_tx_id: null,
      result_json: input.resultJson,
      request_pricing_context: pricingCtx,
      created_at: input.nowIso,
      updated_at: input.nowIso,
      completed_at: completedAt,
    };
  }

  const [row] = await queryAsyncTaskRows(db)`
    INSERT INTO public.async_tasks (
      id, request_id, charge_id, organization_id, api_key_id,
      channel_id, channel_key_id, model_public_id, operation,
      upstream_task_id, status, refund_eligibility, result_json,
      request_pricing_context, completed_at
    ) VALUES (
      ${input.taskUuid}::uuid,
      ${input.requestId}::uuid,
      ${input.chargeId}::uuid,
      ${input.organizationId}::uuid,
      ${input.apiKeyId}::uuid,
      ${input.channelId}::uuid,
      ${input.channelKeyId}::uuid,
      ${input.modelPublicId},
      'videos',
      ${input.upstreamTaskId},
      ${input.status},
      ${refundEligibility},
      ${db.json(input.resultJson)},
      ${pricingCtx !== null ? db.json(pricingCtx) : null},
      ${completedAt}::timestamptz
    )
    ON CONFLICT (request_id) DO UPDATE
      SET updated_at = public.async_tasks.updated_at
    RETURNING __ASYNC_TASK_COLS__
  `;
  if (!row) {
    throw new Error("Failed to persist async task row");
  }
  return normalizeAsyncTaskRecord(row);
}
