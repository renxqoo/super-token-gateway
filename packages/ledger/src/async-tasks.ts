import type { SQL } from "bun";
import { DomainError } from "@gateway/kernel";
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  apiKeys,
  asyncTasks,
  createDrizzle,
  plugins,
  pluginRevocations,
  type LedgerDrizzle,
} from "./schema.ts";
import { refundChargeInTransaction } from "./wallet-operations.ts";
import type {
  ApiKeyRecord,
  AsyncTaskFailureCategory,
  AdapterOverrides,
  AsyncTaskRecord,
  AsyncTaskRefundEligibility,
  AsyncTaskStatus,
} from "./types.ts";

function mapTaskRow(r: typeof asyncTasks.$inferSelect): AsyncTaskRecord {
  return {
    id: r.id,
    request_id: r.requestId,
    charge_id: r.chargeId,
    billing_account_id: r.billingAccountId,
    api_key_id: r.apiKeyId,
    channel_id: r.channelId,
    provider_plugin_id: r.providerPluginId,
    model: r.model,
    operation: r.operation,
    upstream_task_id: r.upstreamTaskId,
    status: r.status,
    user_cancelled: r.userCancelled,
    upstream_billed: r.upstreamBilled,
    failure_category: r.failureCategory,
    refund_eligibility: r.refundEligibility,
    refund_id: r.refundId,
    result_json: r.resultJson,
    created_at: new Date(r.createdAt).toISOString(),
    updated_at: new Date(r.updatedAt).toISOString(),
    completed_at: r.completedAt ? new Date(r.completedAt).toISOString() : null,
  };
}

type CheckTaskKeyPolicy = (
  task: Pick<AsyncTaskRecord, "model" | "operation">,
  key: Pick<ApiKeyRecord, "allowed_cidrs" | "models" | "operations">,
) => void;

const taskOwner = alias(apiKeys, "task_owner");
const taskKeyPolicyFields = {
  allowed_cidrs: apiKeys.allowedCidrs,
  models: apiKeys.models,
  operations: apiKeys.operations,
};

function selectTasksForKey(orm: Pick<LedgerDrizzle, "select">, keyId: string) {
  return orm
    .select({ task: getTableColumns(asyncTasks), key: taskKeyPolicyFields })
    .from(asyncTasks)
    .innerJoin(
      apiKeys,
      and(eq(apiKeys.id, keyId), eq(apiKeys.billingAccountId, asyncTasks.billingAccountId)),
    )
    .leftJoin(
      taskOwner,
      and(
        eq(taskOwner.id, asyncTasks.apiKeyId),
        eq(taskOwner.billingAccountId, apiKeys.billingAccountId),
      ),
    );
}

function visibleTaskForKey(scope: DrizzleSQL, checkedAt = sql`clock_timestamp()`) {
  return and(
    scope,
    eq(apiKeys.enabled, true),
    ne(apiKeys.role, "VIEWER"),
    or(isNull(apiKeys.expiresAt), sql`${apiKeys.expiresAt} > ${checkedAt}`),
    sql`(
      NOT EXISTS (SELECT 1 FROM public.enterprise_accounts a WHERE a.billing_account_id = ${apiKeys.billingAccountId})
      OR EXISTS (
        SELECT 1 FROM public.enterprise_members m
        WHERE m.id = ${apiKeys.enterpriseMemberId} AND m.billing_account_id = ${apiKeys.billingAccountId}
          AND m.revoked_at IS NULL AND NOT m.suspended
      )
    )`,
    or(
      and(
        eq(apiKeys.role, "ADMIN"),
        or(
          isNull(apiKeys.enterpriseMemberId),
          eq(apiKeys.enterpriseMemberId, taskOwner.enterpriseMemberId),
        ),
      ),
      sql`COALESCE(${taskOwner.resourceScopeId}, ${taskOwner.id}) = COALESCE(${apiKeys.resourceScopeId}, ${apiKeys.id})`,
    ),
  );
}

async function findTaskForKey(
  orm: Pick<LedgerDrizzle, "select">,
  scope: DrizzleSQL,
  keyId: string,
  checkPolicy: CheckTaskKeyPolicy,
) {
  const [row] = await selectTasksForKey(orm, keyId).where(visibleTaskForKey(scope));
  if (!row) return null;
  checkPolicy(row.task, row.key);
  return row.task;
}

type CreateTaskInput = {
  id: string;
  request_id: string;
  charge_id: string | null;
  billing_account_id: string;
  api_key_id: string | null;
  channel_id: string;
  provider_plugin_id: string | null;
  model: string;
  operation: string;
  upstream_task_id: string;
  upstream_connection?: {
    base_url: string;
    secret_ciphertext: string;
    adapter_config: AdapterOverrides;
  };
  status?: AsyncTaskStatus;
  result_json?: Record<string, unknown>;
};

async function lockTaskAdmissionAccount(tx: SQL, billingAccountId: string): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(88421207, hashtext(${billingAccountId}::text))`;
}

async function insertAsyncTask(
  orm: Pick<LedgerDrizzle, "insert" | "select">,
  input: CreateTaskInput,
): Promise<AsyncTaskRecord> {
  const [row] = await orm
    .insert(asyncTasks)
    .values({
      id: input.id,
      requestId: input.request_id,
      chargeId: input.charge_id,
      billingAccountId: input.billing_account_id,
      apiKeyId: input.api_key_id,
      channelId: input.channel_id,
      providerPluginId: input.provider_plugin_id,
      model: input.model,
      operation: input.operation,
      upstreamTaskId: input.upstream_task_id,
      upstreamBaseUrl:
        input.upstream_connection?.base_url ??
        sql`(SELECT base_url FROM public.channels WHERE id = ${input.channel_id})`,
      upstreamSecretCiphertext:
        input.upstream_connection?.secret_ciphertext ??
        sql`(SELECT secret_ciphertext FROM public.channels WHERE id = ${input.channel_id})`,
      upstreamAdapterConfig:
        input.upstream_connection?.adapter_config ??
        sql`(SELECT adapter_config FROM public.channels WHERE id = ${input.channel_id})`,
      status: input.status ?? "QUEUED",
      resultJson: input.result_json ?? {},
    })
    .onConflictDoNothing({ target: asyncTasks.requestId })
    .returning();
  if (row) return mapTaskRow(row);
  const [existing] = await orm
    .select()
    .from(asyncTasks)
    .where(eq(asyncTasks.requestId, input.request_id));
  return mapTaskRow(existing!);
}

export async function registerAdmittedTask(
  tx: SQL,
  input: CreateTaskInput,
): Promise<AsyncTaskRecord> {
  await lockTaskAdmissionAccount(tx, input.billing_account_id);
  const [admission] = await tx`SELECT request_id FROM public.async_task_admissions
    WHERE request_id = ${input.request_id} AND billing_account_id = ${input.billing_account_id}
      AND expires_at > statement_timestamp() FOR UPDATE`;
  const taskOrm = createDrizzle(tx);
  if (!admission) {
    const [existing] = await taskOrm
      .select()
      .from(asyncTasks)
      .where(
        and(
          eq(asyncTasks.requestId, input.request_id),
          eq(asyncTasks.billingAccountId, input.billing_account_id),
        ),
      );
    if (existing) return mapTaskRow(existing);
    throw new Error("Video task admission is unavailable");
  }
  const task = await insertAsyncTask(taskOrm, input);
  await tx`DELETE FROM public.async_task_admissions WHERE request_id = ${input.request_id}`;
  return task;
}

export function createAsyncTasksRepository(db: SQL) {
  const orm = createDrizzle(db);

  async function getTaskById(id: string): Promise<AsyncTaskRecord | null> {
    const [row] = await orm.select().from(asyncTasks).where(eq(asyncTasks.id, id));
    return row ? mapTaskRow(row) : null;
  }

  return {
    getTaskById,

    async getTaskConnection(id: string) {
      const [row] = await orm
        .select({
          baseUrl: asyncTasks.upstreamBaseUrl,
          secretCiphertext: asyncTasks.upstreamSecretCiphertext,
          adapterConfig: asyncTasks.upstreamAdapterConfig,
        })
        .from(asyncTasks)
        .where(eq(asyncTasks.id, id));
      return row;
    },

    async loadProviderRevision(id: string) {
      const [row] = await orm
        .select({ config: plugins.providerConfig, name: plugins.name, version: plugins.version })
        .from(plugins)
        .leftJoin(pluginRevocations, eq(pluginRevocations.pluginId, plugins.id))
        .where(
          and(
            eq(plugins.id, id),
            eq(plugins.capability, "PROVIDER"),
            isNull(pluginRevocations.pluginId),
          ),
        );
      return row?.config ? { ...row, config: row.config } : null;
    },

    async reserveTaskSlot(input: {
      requestId: string;
      billingAccountId: string;
      limit: number;
      cancelCooldownMs: number;
      leaseMs: number;
    }): Promise<boolean> {
      return db.begin("isolation level read committed", async (tx) => {
        await lockTaskAdmissionAccount(tx, input.billingAccountId);
        const [result] = await tx<{ admitted: boolean }[]>`
          WITH reserved AS (
            INSERT INTO public.async_task_admissions (request_id, billing_account_id, expires_at)
            SELECT ${input.requestId}::uuid, ${input.billingAccountId}::uuid,
              statement_timestamp() + ${input.leaseMs}::bigint * interval '1 millisecond'
            WHERE (
              SELECT count(*) FROM public.async_tasks
              WHERE billing_account_id = ${input.billingAccountId}
                AND (status IN ('QUEUED', 'PROCESSING') OR (
                  ${input.cancelCooldownMs}::bigint > 0 AND status = 'CANCELLED' AND user_cancelled
                  AND completed_at >= statement_timestamp() - ${input.cancelCooldownMs}::bigint * interval '1 millisecond'
                ))
            ) + (
              SELECT count(*) FROM public.async_task_admissions
              WHERE billing_account_id = ${input.billingAccountId} AND expires_at > statement_timestamp()
            ) < ${input.limit}::int
            ON CONFLICT (request_id) DO NOTHING
            RETURNING request_id
          )
          SELECT EXISTS (SELECT 1 FROM reserved) OR EXISTS (
            SELECT 1 FROM public.async_task_admissions
            WHERE request_id = ${input.requestId} AND billing_account_id = ${input.billingAccountId}
              AND expires_at > statement_timestamp()
          ) AS admitted
        `;
        return result?.admitted === true;
      });
    },

    async releaseTaskSlot(requestId: string, billingAccountId: string): Promise<void> {
      await db`DELETE FROM public.async_task_admissions
        WHERE request_id = ${requestId} AND billing_account_id = ${billingAccountId}`;
    },

    async expireTaskAdmissions(limit = 100): Promise<void> {
      await db`WITH expired AS (
        SELECT request_id FROM public.async_task_admissions WHERE expires_at <= statement_timestamp()
        ORDER BY expires_at, request_id LIMIT ${limit} FOR UPDATE SKIP LOCKED
      ) DELETE FROM public.async_task_admissions AS a USING expired WHERE a.request_id = expired.request_id`;
    },

    async getTaskForKey(
      id: string,
      billingAccountId: string,
      keyId: string,
      checkPolicy: CheckTaskKeyPolicy,
    ) {
      const scope = and(eq(asyncTasks.id, id), eq(asyncTasks.billingAccountId, billingAccountId))!;
      const row = await findTaskForKey(orm, scope, keyId, checkPolicy);
      return row ? mapTaskRow(row) : null;
    },

    async listTasksForKey(
      input: {
        billingAccountId: string;
        keyId: string;
        operation: string;
        status?: AsyncTaskStatus;
        limit: number;
        offset: number;
      },
      checkKey: (key: Pick<ApiKeyRecord, "allowed_cidrs" | "operations">) => void,
    ) {
      return orm.transaction(
        async (tx) => {
          const scope = visibleTaskForKey(
            and(
              eq(asyncTasks.billingAccountId, input.billingAccountId),
              eq(asyncTasks.operation, input.operation),
              input.status ? eq(asyncTasks.status, input.status) : undefined,
              sql`(cardinality(${apiKeys.models}) = 0 OR ${asyncTasks.model} = ANY(${apiKeys.models}))`,
            )!,
            sql`transaction_timestamp()`,
          );
          const visible = selectTasksForKey(tx, input.keyId).where(scope).as("visible_tasks");
          const { allowed_cidrs, operations } = visible.key;
          const [matched] = await tx
            .select({ total: sql<number>`count(*)::int`, key: { allowed_cidrs, operations } })
            .from(visible)
            .groupBy(allowed_cidrs, operations);
          if (!matched) return { items: [], total: 0 };
          checkKey(matched.key);
          const tasks = await tx
            .select(visible.task)
            .from(visible)
            .orderBy(desc(visible.task.createdAt), desc(visible.task.id))
            .limit(input.limit)
            .offset(input.offset);
          return { items: tasks.map(mapTaskRow), total: Number(matched.total) };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async markUserCancelled(
      id: string,
      billingAccountId: string,
      keyId: string,
      checkPolicy: CheckTaskKeyPolicy,
    ): Promise<AsyncTaskRecord | null> {
      const scope = and(eq(asyncTasks.id, id), eq(asyncTasks.billingAccountId, billingAccountId))!;
      if (!(await findTaskForKey(orm, scope, keyId, checkPolicy))) return null;
      return orm.transaction(
        async (tx) => {
          const [task] = await tx
            .select({ id: asyncTasks.id })
            .from(asyncTasks)
            .where(scope)
            .for("no key update");
          if (!task) return null;
          const [key] = await tx
            .select({ id: apiKeys.id })
            .from(apiKeys)
            .where(and(eq(apiKeys.id, keyId), eq(apiKeys.billingAccountId, billingAccountId)))
            .for("share");
          const current = key && (await findTaskForKey(tx, scope, keyId, checkPolicy));
          if (!current) return null;
          if (current.status !== "QUEUED" && current.status !== "PROCESSING")
            return mapTaskRow(current);
          const [row] = await tx
            .update(asyncTasks)
            .set({
              userCancelled: true,
              status: "CANCELLED",
              failureCategory: "USER_CANCELLED",
              refundEligibility: sql`CASE WHEN ${asyncTasks.refundEligibility} = 'PENDING' THEN 'DENIED_USER_CANCELLED' ELSE ${asyncTasks.refundEligibility} END`,
              completedAt: sql`COALESCE(${asyncTasks.completedAt}, clock_timestamp())`,
              updatedAt: sql`clock_timestamp()`,
            })
            .where(scope)
            .returning();
          return row ? mapTaskRow(row) : null;
        },
        { isolationLevel: "read committed" },
      );
    },

    async updateFromPoll(input: {
      id: string;
      status: AsyncTaskStatus;
      upstream_billed?: boolean;
      failure_category?: AsyncTaskFailureCategory | null;
      refund_eligibility?: Exclude<AsyncTaskRefundEligibility, "AUTO_REFUNDED">;
      result_json?: Record<string, unknown>;
    }): Promise<AsyncTaskRecord | null> {
      const terminal =
        input.status === "SUCCEEDED" || input.status === "FAILED" || input.status === "CANCELLED";
      const [row] = await orm
        .update(asyncTasks)
        .set({
          status: sql`CASE WHEN ${asyncTasks.userCancelled} THEN 'CANCELLED' ELSE ${input.status} END`,
          ...(input.upstream_billed !== undefined ? { upstreamBilled: input.upstream_billed } : {}),
          ...(input.failure_category !== undefined
            ? {
                failureCategory: sql`CASE WHEN ${asyncTasks.userCancelled} THEN 'USER_CANCELLED' ELSE ${input.failure_category} END`,
              }
            : {}),
          ...(input.refund_eligibility !== undefined
            ? {
                refundEligibility: sql`CASE WHEN ${asyncTasks.userCancelled} THEN 'DENIED_USER_CANCELLED' ELSE ${input.refund_eligibility} END`,
              }
            : {}),
          ...(input.result_json !== undefined ? { resultJson: input.result_json } : {}),
          ...(terminal ? { completedAt: sql`COALESCE(${asyncTasks.completedAt}, now())` } : {}),
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(asyncTasks.id, input.id),
            inArray(asyncTasks.status, ["QUEUED", "PROCESSING"]),
            eq(asyncTasks.refundEligibility, "PENDING"),
          ),
        )
        .returning();
      if (row) return mapTaskRow(row);
      return getTaskById(input.id);
    },

    async resolveRefundableFailure(input: {
      id: string;
      max_per_24h: number;
      result_json: Record<string, unknown>;
      reason: string;
    }): Promise<AsyncTaskRecord | null> {
      return db.begin("isolation level read committed", async (tx) => {
        const txOrm = createDrizzle(tx);
        const scope = eq(asyncTasks.id, input.id);
        const [task] = await txOrm.select().from(asyncTasks).where(scope).for("no key update");
        if (!task) return null;
        if (
          task.refundEligibility !== "PENDING" ||
          (task.status !== "QUEUED" && task.status !== "PROCESSING")
        )
          return mapTaskRow(task);

        let refundEligibility: AsyncTaskRefundEligibility = "MANUAL_REVIEW";
        let refundId: string | null = null;
        if (task.userCancelled) {
          refundEligibility = "DENIED_USER_CANCELLED";
        } else if (task.chargeId) {
          await tx`SELECT pg_advisory_xact_lock(hashtext('async_refund:' || ${task.billingAccountId}))`;
          const [count] = await tx`
            SELECT count(*)::int AS recent
            FROM public.async_tasks
            WHERE billing_account_id = ${task.billingAccountId}
              AND refund_eligibility = 'AUTO_REFUNDED'
              AND completed_at >= now() - interval '24 hours'
          `;
          if (Number(count?.recent ?? 0) >= input.max_per_24h) {
            refundEligibility = "DENIED_ABUSE_LIMIT";
          } else {
            try {
              const chargeId = task.chargeId;
              const refund = await tx.savepoint((refundTx) =>
                refundChargeInTransaction(refundTx, {
                  charge_id: chargeId,
                  external_ref: `auto-refund:async-task:${task.id}`,
                  reason: input.reason,
                }),
              );
              refundId = refund?.operation_id ?? null;
              refundEligibility = refundId ? "AUTO_REFUNDED" : "NOT_APPLICABLE";
            } catch (error) {
              if (!(
                error instanceof DomainError &&
                (error.code === "refund_external_ref_conflict" ||
                  error.code === "wallet_balance_limit_exceeded")
              )) {
                throw error;
              }
            }
          }
        }
        const [row] = await txOrm
          .update(asyncTasks)
          .set({
            status: task.userCancelled ? "CANCELLED" : "FAILED",
            failureCategory: task.userCancelled ? "USER_CANCELLED" : "UPSTREAM_SYSTEM",
            refundEligibility,
            refundId,
            resultJson: input.result_json,
            completedAt: sql`COALESCE(${asyncTasks.completedAt}, now())`,
            updatedAt: sql`now()`,
          })
          .where(scope)
          .returning();
        return mapTaskRow(row!);
      });
    },

    async expireStaleTasks(olderThanMs: number, limit = 100): Promise<number> {
      const cutoff = new Date(Date.now() - olderThanMs).toISOString();
      const stale = await orm
        .select({ id: asyncTasks.id })
        .from(asyncTasks)
        .where(
          and(
            inArray(asyncTasks.status, ["QUEUED", "PROCESSING"]),
            lt(asyncTasks.updatedAt, cutoff),
          ),
        )
        .limit(limit);
      if (stale.length === 0) return 0;
      const updated = await orm
        .update(asyncTasks)
        .set({
          status: "FAILED",
          failureCategory: "TIMEOUT",
          refundEligibility: sql`CASE WHEN ${asyncTasks.userCancelled} THEN 'DENIED_USER_CANCELLED' ELSE 'MANUAL_REVIEW' END`,
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            inArray(
              asyncTasks.id,
              stale.map((s) => s.id),
            ),
            inArray(asyncTasks.status, ["QUEUED", "PROCESSING"]),
            lt(asyncTasks.updatedAt, cutoff),
          ),
        )
        .returning({ id: asyncTasks.id });
      return updated.length;
    },

    async listTasks(input: {
      billing_account_id?: string;
      member_id?: string;
      status?: AsyncTaskStatus;
      refund_eligibility?: AsyncTaskRefundEligibility;
      limit?: number;
      offset?: number;
    }) {
      const limit = Math.min(200, Math.max(1, input.limit ?? 50));
      const offset = Math.max(0, input.offset ?? 0);
      const conds: DrizzleSQL[] = [];
      if (input.billing_account_id)
        conds.push(eq(asyncTasks.billingAccountId, input.billing_account_id));
      if (input.member_id)
        conds.push(sql`EXISTS (
        SELECT 1 FROM public.api_keys k WHERE k.id = ${asyncTasks.apiKeyId}
          AND k.billing_account_id = ${asyncTasks.billingAccountId}
          AND k.enterprise_member_id = ${input.member_id}
      )`);
      if (input.status) conds.push(eq(asyncTasks.status, input.status));
      if (input.refund_eligibility) {
        conds.push(eq(asyncTasks.refundEligibility, input.refund_eligibility));
      }
      const where = conds.length > 0 ? and(...conds) : undefined;
      const [rows, countRows] = await Promise.all([
        orm
          .select()
          .from(asyncTasks)
          .where(where)
          .orderBy(desc(asyncTasks.createdAt), desc(asyncTasks.id))
          .limit(limit)
          .offset(offset),
        orm
          .select({ total: sql<number>`count(*)::int` })
          .from(asyncTasks)
          .where(where),
      ]);
      return {
        items: rows.map(mapTaskRow),
        total: Number(countRows[0]?.total ?? 0),
        limit,
        offset,
      };
    },
  };
}
