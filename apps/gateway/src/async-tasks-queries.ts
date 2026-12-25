import type { AsyncTaskFailureCategory, AsyncTaskStatus } from "@gateway/db";
import type { SQL } from "bun";
import { isRestrictedMemberKey, type AuthenticatedApiKey } from "./auth.ts";
import {
  normalizeAsyncTaskRecord,
  queryAsyncTaskRows,
  type GatewayAsyncTaskRecord,
} from "./async-tasks-store.ts";

export async function loadAsyncTaskById(
  db: SQL,
  taskId: string,
): Promise<GatewayAsyncTaskRecord | null> {
  const [row] = await queryAsyncTaskRows(db)`
    SELECT __ASYNC_TASK_COLS__
    FROM public.async_tasks
    WHERE id = ${taskId}::uuid
    LIMIT 1
  `;
  return row ? normalizeAsyncTaskRecord(row) : null;
}

export async function findVideoTaskForKey(
  db: SQL,
  taskUuid: string,
  apiKey: AuthenticatedApiKey,
): Promise<GatewayAsyncTaskRecord | null> {
  const rows = isRestrictedMemberKey(apiKey)
    ? await queryAsyncTaskRows(db)`
        SELECT __ASYNC_TASK_COLS__
        FROM public.async_tasks
        WHERE id = ${taskUuid}::uuid
          AND organization_id = ${apiKey.organizationId}::uuid
          AND operation = 'videos'
          AND api_key_id IN (
            SELECT id
            FROM public.api_keys
            WHERE organization_id = ${apiKey.organizationId}::uuid
              AND member_user_id = ${apiKey.memberUserId}::uuid
          )
        LIMIT 1
      `
    : await queryAsyncTaskRows(db)`
        SELECT __ASYNC_TASK_COLS__
        FROM public.async_tasks
        WHERE id = ${taskUuid}::uuid
          AND organization_id = ${apiKey.organizationId}::uuid
          AND operation = 'videos'
        LIMIT 1
      `;
  return rows[0] ? normalizeAsyncTaskRecord(rows[0]) : null;
}

export async function listVideoTasksForKey(input: {
  readonly db: SQL;
  readonly apiKey: AuthenticatedApiKey;
  readonly statusFilter: AsyncTaskStatus | null;
  readonly modelFilter: string | null;
  readonly limit: number;
  readonly offset: number;
}): Promise<{ readonly items: GatewayAsyncTaskRecord[]; readonly total: number }> {
  const { db, apiKey, statusFilter, modelFilter, limit, offset } = input;
  const allowedModelsArr =
    apiKey.allowedModels !== null ? db.array([...apiKey.allowedModels], "TEXT") : null;
  const restrictedMember = isRestrictedMemberKey(apiKey);
  const [rows, countRows] = restrictedMember
    ? await Promise.all([
        queryAsyncTaskRows(db)`
          SELECT __ASYNC_TASK_COLS__
          FROM public.async_tasks
          WHERE organization_id = ${apiKey.organizationId}::uuid
            AND operation = 'videos'
            AND api_key_id IN (
              SELECT id
              FROM public.api_keys
              WHERE organization_id = ${apiKey.organizationId}::uuid
                AND member_user_id = ${apiKey.memberUserId}::uuid
            )
            AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
            AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter})
            AND (${allowedModelsArr}::text[] IS NULL OR model_public_id = ANY(${allowedModelsArr}::text[]))
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit}
          OFFSET ${offset}
        `,
        db<{ total: string }[]>`
          SELECT count(*)::text AS total
          FROM public.async_tasks
          WHERE organization_id = ${apiKey.organizationId}::uuid
            AND operation = 'videos'
            AND api_key_id IN (
              SELECT id
              FROM public.api_keys
              WHERE organization_id = ${apiKey.organizationId}::uuid
                AND member_user_id = ${apiKey.memberUserId}::uuid
            )
            AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
            AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter})
            AND (${allowedModelsArr}::text[] IS NULL OR model_public_id = ANY(${allowedModelsArr}::text[]))
        `,
      ])
    : await Promise.all([
        queryAsyncTaskRows(db)`
          SELECT __ASYNC_TASK_COLS__
          FROM public.async_tasks
          WHERE organization_id = ${apiKey.organizationId}::uuid
            AND operation = 'videos'
            AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
            AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter})
            AND (${allowedModelsArr}::text[] IS NULL OR model_public_id = ANY(${allowedModelsArr}::text[]))
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit}
          OFFSET ${offset}
        `,
        db<{ total: string }[]>`
          SELECT count(*)::text AS total
          FROM public.async_tasks
          WHERE organization_id = ${apiKey.organizationId}::uuid
            AND operation = 'videos'
            AND (${statusFilter}::text IS NULL OR status = ${statusFilter})
            AND (${modelFilter}::text IS NULL OR model_public_id = ${modelFilter})
            AND (${allowedModelsArr}::text[] IS NULL OR model_public_id = ANY(${allowedModelsArr}::text[]))
        `,
      ]);
  return {
    items: rows.map((row) => normalizeAsyncTaskRecord(row)),
    total: Number(countRows[0]?.total ?? "0"),
  };
}

export async function markAsyncTaskSucceeded(
  db: SQL,
  taskId: string,
  rawBody: Record<string, unknown>,
  nowIso: string,
): Promise<GatewayAsyncTaskRecord | null> {
  const [updated] = await queryAsyncTaskRows(db)`
    UPDATE public.async_tasks
    SET
      status = 'SUCCEEDED',
      refund_eligibility = 'NOT_APPLICABLE',
      result_json = ${db.json(rawBody)},
      completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
      updated_at = now()
    WHERE id = ${taskId}::uuid
      AND status IN ('QUEUED', 'PROCESSING')
    RETURNING __ASYNC_TASK_COLS__
  `;
  return updated ? normalizeAsyncTaskRecord(updated) : null;
}

export async function markAsyncTaskCancelledFromPoll(
  db: SQL,
  taskId: string,
  rawBody: Record<string, unknown>,
  nowIso: string,
): Promise<GatewayAsyncTaskRecord | null> {
  const [updated] = await queryAsyncTaskRows(db)`
    UPDATE public.async_tasks
    SET
      status = 'CANCELLED',
      failure_category = CASE WHEN user_cancelled THEN 'USER_CANCELLED' ELSE failure_category END,
      refund_eligibility = CASE WHEN user_cancelled THEN 'DENIED_USER_CANCELLED' ELSE refund_eligibility END,
      result_json = ${db.json(rawBody)},
      completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
      updated_at = now()
    WHERE id = ${taskId}::uuid
      AND status IN ('QUEUED', 'PROCESSING')
    RETURNING __ASYNC_TASK_COLS__
  `;
  return updated ? normalizeAsyncTaskRecord(updated) : null;
}

export async function markAsyncTaskFailedFromPoll(
  db: SQL,
  taskId: string,
  failureCategory: AsyncTaskFailureCategory,
  upstreamBilled: boolean,
  rawBody: Record<string, unknown>,
  nowIso: string,
): Promise<GatewayAsyncTaskRecord | null> {
  const [updated] = await queryAsyncTaskRows(db)`
    UPDATE public.async_tasks
    SET
      status = 'FAILED',
      failure_category = ${failureCategory},
      upstream_billed = ${upstreamBilled},
      result_json = ${db.json(rawBody)},
      completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
      updated_at = now()
    WHERE id = ${taskId}::uuid
      AND status IN ('QUEUED', 'PROCESSING')
    RETURNING __ASYNC_TASK_COLS__
  `;
  return updated ? normalizeAsyncTaskRecord(updated) : null;
}

export async function markAsyncTaskProgressFromPoll(
  db: SQL,
  taskId: string,
  status: "QUEUED" | "PROCESSING",
  rawBody: Record<string, unknown>,
): Promise<GatewayAsyncTaskRecord | null> {
  const [updated] = await queryAsyncTaskRows(db)`
    UPDATE public.async_tasks
    SET
      status = ${status},
      result_json = ${db.json(rawBody)},
      updated_at = now()
    WHERE id = ${taskId}::uuid
      AND status IN ('QUEUED', 'PROCESSING')
    RETURNING __ASYNC_TASK_COLS__
  `;
  return updated ? normalizeAsyncTaskRecord(updated) : null;
}

export async function markVideoTaskUserCancelled(
  db: SQL,
  taskId: string,
  organizationId: string,
  nowIso: string,
): Promise<GatewayAsyncTaskRecord | null> {
  const [updated] = await queryAsyncTaskRows(db)`
    UPDATE public.async_tasks
    SET
      user_cancelled = true,
      status = 'CANCELLED',
      failure_category = 'USER_CANCELLED',
      refund_eligibility = 'DENIED_USER_CANCELLED',
      completed_at = COALESCE(completed_at, ${nowIso}::timestamptz),
      updated_at = now()
    WHERE id = ${taskId}::uuid
      AND organization_id = ${organizationId}::uuid
      AND operation = 'videos'
      AND status IN ('QUEUED', 'PROCESSING')
    RETURNING __ASYNC_TASK_COLS__
  `;
  return updated ? normalizeAsyncTaskRecord(updated) : null;
}
