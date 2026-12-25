import {
  fastUuidV7,
  type AsyncTaskFailureCategory,
  type AsyncTaskOperation,
  type AsyncTaskRefundEligibility,
  type AsyncTaskStatus,
} from "@gateway/db";
import type { SQL } from "bun";
import { readOrgBalanceInTx } from "./hydration.ts";
import {
  BillingError,
  type HydratedKeySpend,
  type HydratedMemberAllocation,
  type HydratedOrgBalance,
  type QuotaGuard,
} from "./types.ts";
import { lockWalletsAsc, refundUsageChargeInTx } from "./wallet-mutations.ts";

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

export type ReconcileAsyncTaskRefundResult = {
  readonly task: AsyncTaskRecord;
  readonly refunded: boolean;
  readonly refundedAtoms: bigint;
  readonly transactionId: string | null;
};

export type ResolveManualReviewAsyncTaskInput = {
  readonly taskId: string;
  readonly action: "REFUND" | "DENY";
  readonly reason: string;
  readonly actorUserId?: string | null | undefined;
  readonly ip?: string | null | undefined;
};

export type ResolveManualReviewAsyncTaskResult = {
  readonly task: AsyncTaskRecord;
  readonly action: "REFUND" | "DENY";
  readonly refunded: boolean;
  readonly refundedAtoms: bigint;
  readonly cashRefundAtoms: bigint;
  readonly grantRefundAtoms: bigint;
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

const ASYNC_TASK_COLS = `
  id, request_id, charge_id, organization_id, api_key_id,
  channel_id, channel_key_id, model_public_id, operation,
  upstream_task_id, status, user_cancelled, upstream_billed,
  failure_category, refund_eligibility, refund_tx_id, result_json,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
  to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at
`;

async function selectAsyncTaskById(
  conn: SQL,
  id: string,
  forUpdate = false,
): Promise<AsyncTaskRecord | null> {
  const rows = await conn.unsafe<RawAsyncTaskRow[]>(
    `SELECT ${ASYNC_TASK_COLS} FROM public.async_tasks WHERE id = $1::uuid${forUpdate ? " FOR UPDATE" : ""}`,
    [id],
  );
  const row = rows[0];
  return row ? normalizeAsyncTaskRow(row) : null;
}

async function updatePendingDecisionInTx(
  tx: SQL,
  task: AsyncTaskRecord,
  eligibility: AsyncTaskRefundEligibility,
  opts?: {
    failureCategory?: AsyncTaskFailureCategory | null;
    upstreamBilled?: boolean;
    refundTxId?: string | null;
  },
): Promise<AsyncTaskRecord> {
  const rows = await tx.unsafe<RawAsyncTaskRow[]>(
    `UPDATE public.async_tasks
     SET
       refund_eligibility = $1,
       failure_category = COALESCE($2, failure_category),
       upstream_billed = CASE WHEN $3::boolean THEN true ELSE upstream_billed END,
       refund_tx_id = COALESCE($4::uuid, refund_tx_id),
       updated_at = now()
     WHERE id = $5::uuid
       AND refund_eligibility = 'PENDING'
     RETURNING ${ASYNC_TASK_COLS}`,
    [
      eligibility,
      opts?.failureCategory ?? null,
      opts?.upstreamBilled === true,
      opts?.refundTxId ?? null,
      task.id,
    ],
  );
  return rows[0] ? normalizeAsyncTaskRow(rows[0]) : task;
}

export async function reconcileAsyncTaskRefund(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  rawTaskId: string,
): Promise<ReconcileAsyncTaskRefundResult | null> {
  const taskId = parseAsyncTaskUuid(rawTaskId);
  if (!taskId) return null;

  const [probe] = await db<{ organization_id: string }[]>`
    SELECT organization_id
    FROM public.async_tasks
    WHERE id = ${taskId}::uuid
  `;
  if (!probe) return null;

  type TxOut = {
    readonly result: ReconcileAsyncTaskRefundResult;
    readonly orgSnap: HydratedOrgBalance | null;
    readonly keySnap: HydratedKeySpend | null;
    readonly memberSnap: HydratedMemberAllocation | null;
  };

  const txOut = await db.begin(
    "isolation level read committed",
    async (tx): Promise<TxOut | null> => {
      const w = (await lockWalletsAsc(tx, [probe.organization_id])).get(probe.organization_id)!;
      const task = await selectAsyncTaskById(tx, taskId, true);
      if (!task) return null;
      const done = (finalTask: AsyncTaskRecord): TxOut => ({
        result: {
          task: finalTask,
          refunded: false,
          refundedAtoms: 0n,
          transactionId: finalTask.refund_tx_id,
        },
        orgSnap: null,
        keySnap: null,
        memberSnap: null,
      });
      if (task.refund_eligibility !== "PENDING") {
        return done(task);
      }
      if (task.status === "SUCCEEDED") {
        return done(await updatePendingDecisionInTx(tx, task, "NOT_APPLICABLE"));
      }
      if (task.user_cancelled) {
        return done(
          await updatePendingDecisionInTx(tx, task, "DENIED_USER_CANCELLED", {
            failureCategory: "USER_CANCELLED",
          }),
        );
      }
      if (task.status !== "FAILED" && task.status !== "CANCELLED") {
        return done(task);
      }
      if (task.upstream_billed || task.failure_category === "UPSTREAM_BILLED") {
        return done(
          await updatePendingDecisionInTx(tx, task, "DENIED_UPSTREAM_BILLED", {
            failureCategory: "UPSTREAM_BILLED",
            upstreamBilled: true,
          }),
        );
      }
      if (task.status === "CANCELLED") {
        if (task.failure_category !== "UPSTREAM_SYSTEM") {
          return done(
            await updatePendingDecisionInTx(tx, task, "MANUAL_REVIEW", {
              failureCategory:
                task.failure_category && task.failure_category !== "USER_CANCELLED"
                  ? task.failure_category
                  : "UNKNOWN",
            }),
          );
        }
      } else {
        if (
          task.failure_category === "CONTENT_POLICY" ||
          task.failure_category === "INVALID_INPUT"
        ) {
          return done(await updatePendingDecisionInTx(tx, task, "DENIED_POLICY_OR_CLIENT"));
        }
        if (task.failure_category !== "UPSTREAM_SYSTEM" && task.failure_category !== "TIMEOUT") {
          return done(
            await updatePendingDecisionInTx(tx, task, "MANUAL_REVIEW", {
              failureCategory: "UNKNOWN",
            }),
          );
        }
      }
      if (!task.charge_id) {
        return done(await updatePendingDecisionInTx(tx, task, "NOT_APPLICABLE"));
      }
      const [chargeExists] = await tx<{ id: string }[]>`
      SELECT id
      FROM public.usage_charges
      WHERE id = ${task.charge_id}::uuid
        AND organization_id = ${w.organizationId}::uuid
      LIMIT 1
    `;
      if (!chargeExists) {
        return done(await updatePendingDecisionInTx(tx, task, "NOT_APPLICABLE"));
      }

      const refundRes = await refundUsageChargeInTx(tx, w, {
        chargeId: task.charge_id,
        idempotencyKey: `async_refund:${task.id}`,
        reason: `Async task auto-refund (${task.failure_category})`,
      });

      if (refundRes.alreadyFullyRefunded || !refundRes.transactionId) {
        const [existingRefTx] = await tx<{ id: string }[]>`
        SELECT id
        FROM public.wallet_transactions
        WHERE organization_id = ${w.organizationId}::uuid
          AND kind = 'CHARGE_REFUND'
          AND reference_type = 'usage_charge'
          AND reference_id = ${task.charge_id}
        ORDER BY created_at DESC
        LIMIT 1
      `;
        return done(
          await updatePendingDecisionInTx(tx, task, "NOT_APPLICABLE", {
            refundTxId: existingRefTx?.id ?? null,
          }),
        );
      }

      const finalTask = await updatePendingDecisionInTx(tx, task, "AUTO_REFUNDED", {
        refundTxId: refundRes.transactionId,
      });
      const orgSnap = await readOrgBalanceInTx(tx, w.organizationId);
      return {
        result: {
          task: finalTask,
          refunded: refundRes.applied,
          refundedAtoms: refundRes.applied ? refundRes.refundedAtoms : 0n,
          transactionId: refundRes.transactionId,
        },
        orgSnap,
        keySnap: refundRes.keySpendSnapshot,
        memberSnap: refundRes.memberAllocationSnapshot,
      };
    },
  );

  if (!txOut) return null;
  if (quotaGuard) {
    if (txOut.orgSnap) await quotaGuard.syncBalance(txOut.orgSnap);
    if (txOut.keySnap) await quotaGuard.hydrateKey(txOut.keySnap).catch(() => undefined);
    if (txOut.memberSnap) await quotaGuard.syncMemberAllocation(txOut.memberSnap);
  }
  return txOut.result;
}

export async function resolveManualReviewAsyncTask(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: ResolveManualReviewAsyncTaskInput,
): Promise<ResolveManualReviewAsyncTaskResult> {
  const taskUuid = parseAsyncTaskUuid(input.taskId);
  if (!taskUuid) {
    throw new BillingError("INVALID_TASK_ID", "Invalid async task identifier", 400);
  }

  const [probe] = await db<{ organization_id: string }[]>`
    SELECT organization_id
    FROM public.async_tasks
    WHERE id = ${taskUuid}::uuid
  `;
  if (!probe) {
    throw new BillingError("ASYNC_TASK_NOT_FOUND", "Async task not found", 404);
  }

  const txOut = await db.begin("isolation level read committed", async (tx) => {
    const w = (await lockWalletsAsc(tx, [probe.organization_id])).get(probe.organization_id)!;
    const task = await selectAsyncTaskById(tx, taskUuid, true);
    if (!task) {
      throw new BillingError("ASYNC_TASK_NOT_FOUND", "Async task not found", 404);
    }
    if (task.refund_eligibility !== "MANUAL_REVIEW") {
      throw new BillingError(
        "ASYNC_TASK_ALREADY_RESOLVED",
        `Async task refund eligibility is already ${task.refund_eligibility}`,
        409,
      );
    }

    if (input.action === "DENY") {
      const [updated] = await tx.unsafe<RawAsyncTaskRow[]>(
        `UPDATE public.async_tasks
         SET refund_eligibility = 'DENIED_POLICY_OR_CLIENT', updated_at = now()
         WHERE id = $1::uuid AND refund_eligibility = 'MANUAL_REVIEW'
         RETURNING ${ASYNC_TASK_COLS}`,
        [taskUuid],
      );
      if (!updated) {
        throw new BillingError(
          "ASYNC_TASK_ALREADY_RESOLVED",
          "Async task was already resolved",
          409,
        );
      }
      await tx`
        INSERT INTO public.admin_audit_logs (id, actor_user_id, organization_id, action, target_type, target_id, payload, ip)
        VALUES (
          ${fastUuidV7()}::uuid,
          ${input.actorUserId ?? null}::uuid,
          ${w.organizationId}::uuid,
          'async_task.resolve.deny',
          'async_task',
          ${taskUuid},
          ${tx.json({ reason: input.reason })},
          ${input.ip ?? null}
        )
      `;
      return {
        result: {
          task: normalizeAsyncTaskRow(updated),
          action: "DENY" as const,
          refunded: false,
          refundedAtoms: 0n,
          cashRefundAtoms: 0n,
          grantRefundAtoms: 0n,
          transactionId: null,
        },
        orgSnap: null as HydratedOrgBalance | null,
        keySnap: null as HydratedKeySpend | null,
        memberSnap: null as HydratedMemberAllocation | null,
      };
    }

    if (!task.charge_id) {
      throw new BillingError("ASYNC_TASK_NO_CHARGE", "Async task has no associated charge", 409);
    }
    const refundRes = await refundUsageChargeInTx(tx, w, {
      chargeId: task.charge_id,
      idempotencyKey: `async_refund:${task.id}`,
      reason: `Manual review refund: ${input.reason}`,
      actorUserId: input.actorUserId,
      ip: input.ip,
    });
    if (refundRes.alreadyFullyRefunded || !refundRes.transactionId) {
      throw new BillingError("CHARGE_ALREADY_REFUNDED", "Charge has already been refunded", 409);
    }
    const [updated] = await tx.unsafe<RawAsyncTaskRow[]>(
      `UPDATE public.async_tasks
       SET
         refund_eligibility = 'AUTO_REFUNDED',
         refund_tx_id = $1::uuid,
         updated_at = now()
       WHERE id = $2::uuid AND refund_eligibility = 'MANUAL_REVIEW'
       RETURNING ${ASYNC_TASK_COLS}`,
      [refundRes.transactionId, taskUuid],
    );
    if (!updated) {
      throw new BillingError("ASYNC_TASK_ALREADY_RESOLVED", "Async task was already resolved", 409);
    }
    await tx`
      INSERT INTO public.admin_audit_logs (id, actor_user_id, organization_id, action, target_type, target_id, payload, ip)
      VALUES (
        ${fastUuidV7()}::uuid,
        ${input.actorUserId ?? null}::uuid,
        ${w.organizationId}::uuid,
        'async_task.resolve.refund',
        'async_task',
        ${taskUuid},
        ${tx.json({
          charge_id: task.charge_id,
          amount_atoms: refundRes.refundedAtoms.toString(),
          transaction_id: refundRes.transactionId,
          reason: input.reason,
        })},
        ${input.ip ?? null}
      )
    `;
    const orgSnap = await readOrgBalanceInTx(tx, w.organizationId);
    return {
      result: {
        task: normalizeAsyncTaskRow(updated),
        action: "REFUND" as const,
        refunded: refundRes.applied,
        refundedAtoms: refundRes.refundedAtoms,
        cashRefundAtoms: refundRes.cashRefundAtoms,
        grantRefundAtoms: refundRes.grantRefundAtoms,
        transactionId: refundRes.transactionId,
      },
      orgSnap,
      keySnap: refundRes.keySpendSnapshot,
      memberSnap: refundRes.memberAllocationSnapshot,
    };
  });

  if (quotaGuard) {
    if (txOut.orgSnap) await quotaGuard.syncBalance(txOut.orgSnap);
    if (txOut.keySnap) await quotaGuard.hydrateKey(txOut.keySnap).catch(() => undefined);
    if (txOut.memberSnap) await quotaGuard.syncMemberAllocation(txOut.memberSnap);
  }
  return txOut.result;
}
