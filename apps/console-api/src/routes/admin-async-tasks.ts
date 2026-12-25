import { BillingError, parseAsyncTaskUuid, resolveManualReviewAsyncTask } from "@gateway/billing";
import {
  asyncTaskOperationSchema,
  asyncTaskRefundEligibilitySchema,
  asyncTaskStatusSchema,
  GatewayError,
  resolveAsyncTaskInputSchema,
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const adminAsyncTasksQuerySchema = z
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

type RawAdminAsyncTaskRow = {
  id: string;
  request_id: string;
  charge_id: string | null;
  organization_id: string;
  organization_name: string | null;
  api_key_id: string | null;
  channel_id: string | null;
  channel_key_id: string | null;
  model_public_id: string;
  operation: "videos" | "batches";
  upstream_task_id: string | null;
  status: "QUEUED" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  user_cancelled: boolean;
  upstream_billed: boolean;
  failure_category: string | null;
  refund_eligibility: string;
  refund_tx_id: string | null;
  result_json: Record<string, unknown> | string | null;
  charge_currency: string | null;
  charge_cost_atoms: string | null;
  charge_refunded_atoms: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  cursor_ts?: string | undefined;
};

function mapAdminAsyncTask(row: RawAdminAsyncTaskRow) {
  const rest = { ...row };
  delete rest.cursor_ts;
  return {
    ...rest,
    public_id: `task_${rest.id}`,
    result_json:
      rest.result_json === null || rest.result_json === undefined
        ? null
        : parseJsonField<Record<string, unknown> | null>(rest.result_json, null),
  };
}

export function registerAdminAsyncTaskRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/async-tasks", requireAdmin, async (c) => {
    const query = parseQuery(c, adminAsyncTasksQuerySchema);
    const rows = await deps.db<RawAdminAsyncTaskRow[]>`
      SELECT
        t.id,
        t.request_id,
        t.charge_id,
        t.organization_id,
        o.name AS organization_name,
        t.api_key_id,
        t.channel_id,
        t.channel_key_id,
        t.model_public_id,
        t.operation,
        t.upstream_task_id,
        t.status,
        t.user_cancelled,
        t.upstream_billed,
        t.failure_category,
        t.refund_eligibility,
        t.refund_tx_id,
        t.result_json,
        uc.customer_currency AS charge_currency,
        uc.customer_cost_atoms::text AS charge_cost_atoms,
        uc.refunded_atoms::text AS charge_refunded_atoms,
        to_char(t.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(t.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts,
        to_char(t.updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at,
        to_char(t.completed_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS completed_at
      FROM public.async_tasks t
      LEFT JOIN public.organizations o ON o.id = t.organization_id
      LEFT JOIN public.usage_charges uc ON uc.id = t.charge_id
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR t.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR t.status = ${query.status ?? null}::text)
        AND (${query.operation ?? null}::text IS NULL OR t.operation = ${query.operation ?? null}::text)
        AND (${query.refund_eligibility ?? null}::text IS NULL OR t.refund_eligibility = ${query.refund_eligibility ?? null}::text)
        AND (${query.model_public_id ?? null}::text IS NULL OR t.model_public_id = ${query.model_public_id ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (t.created_at, t.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT ${query.limit + 1}
    `;

    const page = sliceCursorPage(
      rows,
      query.limit,
      (lastRaw) => ({
        before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at,
        before_id: lastRaw.id,
      }),
      mapAdminAsyncTask,
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });

  app.post("/admin/v1/async-tasks/:taskId/resolve", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
    if (!taskUuid) {
      throw new GatewayError(400, "invalid_task_id", "Invalid async task identifier");
    }
    const input = await parseJsonBody(c, resolveAsyncTaskInputSchema);
    const ip = getClientIp(c);

    let resolved;
    try {
      resolved = await resolveManualReviewAsyncTask(deps.db, deps.quotaGuard, {
        taskId: taskUuid,
        action: input.action,
        reason: input.reason,
        actorUserId: auth.user.id,
        ip,
      });
    } catch (error) {
      if (error instanceof BillingError) {
        throw new GatewayError(error.httpStatus, error.code.toLowerCase(), error.message);
      }
      throw error;
    }

    const mappedTask = {
      ...resolved.task,
      organization_name: null,
      charge_currency: null,
      charge_cost_atoms: null,
      charge_refunded_atoms: null,
      public_id: `task_${resolved.task.id}`,
    };

    if (resolved.action === "DENY") {
      return c.json({
        task: mappedTask,
        action: "DENY",
        refunded: false,
        refunded_atoms: "0",
        transaction_id: null,
      });
    }

    return c.json({
      task: mappedTask,
      action: "REFUND",
      refunded: resolved.refunded,
      refunded_atoms: resolved.refundedAtoms.toString(),
      transaction_id: resolved.transactionId,
      cash_refund_atoms: resolved.cashRefundAtoms.toString(),
      grant_refund_atoms: resolved.grantRefundAtoms.toString(),
    });
  });
}
