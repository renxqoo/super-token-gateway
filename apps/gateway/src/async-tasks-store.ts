import type { AsyncTaskRecord } from "@gateway/billing";
import { customerAsyncTaskResult } from "@gateway/contracts";
import type { AsyncTaskRefundEligibility, AsyncTaskStatus } from "@gateway/db";
import type { SQL } from "bun";

type RawAsyncTaskRow = Omit<AsyncTaskRecord, "result_json"> & {
  result_json: Record<string, unknown> | string | null;
};

export function normalizeAsyncTaskRecord(row: RawAsyncTaskRow): AsyncTaskRecord {
  let resultJson: Record<string, unknown> | null = null;
  if (row.result_json !== null && row.result_json !== undefined) {
    if (typeof row.result_json === "string") {
      try {
        const parsed: unknown = JSON.parse(row.result_json);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          resultJson = parsed as Record<string, unknown>;
        }
      } catch {
        resultJson = null;
      }
    } else if (typeof row.result_json === "object" && !Array.isArray(row.result_json)) {
      resultJson = row.result_json;
    }
  }
  return {
    ...row,
    result_json: resultJson,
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
    readonly nowIso: string;
  },
): Promise<AsyncTaskRecord> {
  const isTerminal =
    input.status === "SUCCEEDED" || input.status === "FAILED" || input.status === "CANCELLED";
  const refundEligibility: AsyncTaskRefundEligibility =
    input.status === "SUCCEEDED" ? "NOT_APPLICABLE" : "PENDING";
  const completedAt = isTerminal ? input.nowIso : null;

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
      created_at: input.nowIso,
      updated_at: input.nowIso,
      completed_at: completedAt,
    };
  }

  const [row] = await db<RawAsyncTaskRow[]>`
    INSERT INTO public.async_tasks (
      id, request_id, charge_id, organization_id, api_key_id,
      channel_id, channel_key_id, model_public_id, operation,
      upstream_task_id, status, refund_eligibility, result_json, completed_at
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
      ${completedAt}::timestamptz
    )
    ON CONFLICT (request_id) DO UPDATE
      SET updated_at = public.async_tasks.updated_at
    RETURNING
      id, request_id, charge_id, organization_id, api_key_id,
      channel_id, channel_key_id, model_public_id, operation,
      upstream_task_id, status, user_cancelled, upstream_billed,
      failure_category, refund_eligibility, refund_tx_id, result_json,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
      to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
  `;
  if (!row) {
    throw new Error("Failed to persist async task row");
  }
  return normalizeAsyncTaskRecord(row);
}
