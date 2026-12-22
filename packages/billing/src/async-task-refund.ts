import type {
  AsyncTaskFailureCategory,
  AsyncTaskOperation,
  AsyncTaskRefundEligibility,
  AsyncTaskStatus,
} from "@gateway/db";
import type { SQL } from "bun";
import type { QuotaGuard } from "./types.ts";
import { refundUsageCharge } from "./wallet-mutations.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AsyncTaskRecord = {
  readonly id: string;
  readonly request_id: string;
  readonly charge_id: string | null;
  readonly organization_id: string;
  readonly api_key_id: string | null;
  readonly channel_id: string | null;
  readonly channel_key_id: string | null;
  readonly model_public_id: string;
  readonly operation: AsyncTaskOperation;
  readonly upstream_task_id: string | null;
  readonly status: AsyncTaskStatus;
  readonly user_cancelled: boolean;
  readonly upstream_billed: boolean;
  readonly failure_category: AsyncTaskFailureCategory | null;
  readonly refund_eligibility: AsyncTaskRefundEligibility;
  readonly refund_tx_id: string | null;
  readonly result_json: Record<string, unknown> | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
};

type RawAsyncTaskRow = Omit<AsyncTaskRecord, "result_json"> & {
  result_json: Record<string, unknown> | string | null;
};

type ChargeRefundProbe = {
  id: string;
  customer_cost_atoms: string;
  refunded_atoms: string;
};

export type ReconcileAsyncTaskRefundResult = {
  readonly task: AsyncTaskRecord;
  readonly refunded: boolean;
  readonly refundedAtoms: bigint;
  readonly transactionId: string | null;
};

export function parseAsyncTaskUuid(rawId: string): string | null {
  const trimmed = rawId.trim();
  const candidate = trimmed.startsWith("task_") ? trimmed.slice(5) : trimmed;
  return UUID_RE.test(candidate) ? candidate : null;
}

function normalizeAsyncTaskRow(row: RawAsyncTaskRow): AsyncTaskRecord {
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

async function selectAsyncTaskById(
  conn: SQL,
  id: string,
  forUpdate = false,
): Promise<AsyncTaskRecord | null> {
  const rows = forUpdate
    ? await conn<RawAsyncTaskRow[]>`
        SELECT
          id, request_id, charge_id, organization_id, api_key_id,
          channel_id, channel_key_id, model_public_id, operation,
          upstream_task_id, status, user_cancelled, upstream_billed,
          failure_category, refund_eligibility, refund_tx_id, result_json,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
          to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
        FROM public.async_tasks
        WHERE id = ${id}::uuid
        FOR UPDATE
      `
    : await conn<RawAsyncTaskRow[]>`
        SELECT
          id, request_id, charge_id, organization_id, api_key_id,
          channel_id, channel_key_id, model_public_id, operation,
          upstream_task_id, status, user_cancelled, upstream_billed,
          failure_category, refund_eligibility, refund_tx_id, result_json,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
          to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
        FROM public.async_tasks
        WHERE id = ${id}::uuid
      `;
  const row = rows[0];
  return row ? normalizeAsyncTaskRow(row) : null;
}

type ClassificationDecision =
  | { readonly action: "done"; readonly task: AsyncTaskRecord }
  | {
      readonly action: "refund";
      readonly taskId: string;
      readonly chargeId: string;
      readonly failureCategory: "UPSTREAM_SYSTEM" | "TIMEOUT";
    };

export async function reconcileAsyncTaskRefund(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  rawTaskId: string,
): Promise<ReconcileAsyncTaskRefundResult | null> {
  const taskId = parseAsyncTaskUuid(rawTaskId);
  if (!taskId) return null;

  const decision = await db.begin(
    "isolation level read committed",
    async (tx): Promise<ClassificationDecision | null> => {
      const task = await selectAsyncTaskById(tx, taskId, true);
      if (!task) return null;
      if (task.refund_eligibility !== "PENDING") {
        return { action: "done", task };
      }

      const updateDecision = async (
        eligibility: AsyncTaskRefundEligibility,
        opts?: {
          failureCategory?: AsyncTaskFailureCategory | null;
          upstreamBilled?: boolean;
        },
      ): Promise<ClassificationDecision> => {
        const [updated] = await tx<RawAsyncTaskRow[]>`
        UPDATE public.async_tasks
        SET
          refund_eligibility = ${eligibility},
          failure_category = COALESCE(${opts?.failureCategory ?? null}, failure_category),
          upstream_billed = CASE WHEN ${opts?.upstreamBilled === true} THEN true ELSE upstream_billed END,
          updated_at = now()
        WHERE id = ${task.id}::uuid
          AND refund_eligibility = 'PENDING'
        RETURNING
          id, request_id, charge_id, organization_id, api_key_id,
          channel_id, channel_key_id, model_public_id, operation,
          upstream_task_id, status, user_cancelled, upstream_billed,
          failure_category, refund_eligibility, refund_tx_id, result_json,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
          to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
      `;
        return { action: "done", task: updated ? normalizeAsyncTaskRow(updated) : task };
      };

      if (task.status === "SUCCEEDED") {
        return updateDecision("NOT_APPLICABLE");
      }
      if (task.status === "CANCELLED" || task.user_cancelled) {
        return updateDecision("DENIED_USER_CANCELLED", { failureCategory: "USER_CANCELLED" });
      }
      if (task.status !== "FAILED") {
        return { action: "done", task };
      }
      if (task.upstream_billed || task.failure_category === "UPSTREAM_BILLED") {
        return updateDecision("DENIED_UPSTREAM_BILLED", {
          failureCategory: "UPSTREAM_BILLED",
          upstreamBilled: true,
        });
      }
      if (task.failure_category === "USER_CANCELLED") {
        return updateDecision("DENIED_USER_CANCELLED");
      }
      if (task.failure_category === "CONTENT_POLICY" || task.failure_category === "INVALID_INPUT") {
        return updateDecision("DENIED_POLICY_OR_CLIENT");
      }
      if (task.failure_category === "UPSTREAM_SYSTEM" || task.failure_category === "TIMEOUT") {
        if (!task.charge_id) {
          return updateDecision("NOT_APPLICABLE");
        }
        return {
          action: "refund",
          taskId: task.id,
          chargeId: task.charge_id,
          failureCategory: task.failure_category,
        };
      }
      return updateDecision("MANUAL_REVIEW", { failureCategory: "UNKNOWN" });
    },
  );

  if (!decision) return null;
  if (decision.action === "done") {
    return {
      task: decision.task,
      refunded: false,
      refundedAtoms: 0n,
      transactionId: decision.task.refund_tx_id,
    };
  }

  const [charge] = await db<ChargeRefundProbe[]>`
    SELECT id, customer_cost_atoms::text, refunded_atoms::text
    FROM public.usage_charges
    WHERE id = ${decision.chargeId}::uuid
    LIMIT 1
  `;
  const idempotencyKey = `async_refund:${decision.taskId}`;

  if (!charge) {
    const [updated] = await db<RawAsyncTaskRow[]>`
      UPDATE public.async_tasks
      SET refund_eligibility = 'NOT_APPLICABLE', updated_at = now()
      WHERE id = ${decision.taskId}::uuid AND refund_eligibility = 'PENDING'
      RETURNING
        id, request_id, charge_id, organization_id, api_key_id,
        channel_id, channel_key_id, model_public_id, operation,
        upstream_task_id, status, user_cancelled, upstream_billed,
        failure_category, refund_eligibility, refund_tx_id, result_json,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
        to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
    `;
    const finalTask = updated
      ? normalizeAsyncTaskRow(updated)
      : await selectAsyncTaskById(db, decision.taskId);
    return finalTask
      ? {
          task: finalTask,
          refunded: false,
          refundedAtoms: 0n,
          transactionId: finalTask.refund_tx_id,
        }
      : null;
  }

  const totalCost = BigInt(charge.customer_cost_atoms);
  if (totalCost <= 0n) {
    const [updated] = await db<RawAsyncTaskRow[]>`
      UPDATE public.async_tasks
      SET refund_eligibility = 'NOT_APPLICABLE', updated_at = now()
      WHERE id = ${decision.taskId}::uuid AND refund_eligibility = 'PENDING'
      RETURNING
        id, request_id, charge_id, organization_id, api_key_id,
        channel_id, channel_key_id, model_public_id, operation,
        upstream_task_id, status, user_cancelled, upstream_billed,
        failure_category, refund_eligibility, refund_tx_id, result_json,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
        to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
    `;
    const finalTask = updated
      ? normalizeAsyncTaskRow(updated)
      : await selectAsyncTaskById(db, decision.taskId);
    return finalTask
      ? {
          task: finalTask,
          refunded: false,
          refundedAtoms: 0n,
          transactionId: finalTask.refund_tx_id,
        }
      : null;
  }

  const refundResult = await refundUsageCharge(db, quotaGuard, {
    chargeId: charge.id,
    amountAtoms: totalCost,
    idempotencyKey,
    reason: `Async task auto-refund (${decision.failureCategory})`,
  });

  const [updated] = await db<RawAsyncTaskRow[]>`
    UPDATE public.async_tasks
    SET
      refund_eligibility = 'AUTO_REFUNDED',
      refund_tx_id = ${refundResult.transactionId}::uuid,
      updated_at = now()
    WHERE id = ${decision.taskId}::uuid
      AND refund_eligibility = 'PENDING'
    RETURNING
      id, request_id, charge_id, organization_id, api_key_id,
      channel_id, channel_key_id, model_public_id, operation,
      upstream_task_id, status, user_cancelled, upstream_billed,
      failure_category, refund_eligibility, refund_tx_id, result_json,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
      to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
  `;
  const finalTask = updated
    ? normalizeAsyncTaskRow(updated)
    : await selectAsyncTaskById(db, decision.taskId);
  if (!finalTask) return null;
  return {
    task: finalTask,
    refunded: refundResult.applied,
    refundedAtoms: refundResult.applied ? totalCost : 0n,
    transactionId: refundResult.transactionId,
  };
}
