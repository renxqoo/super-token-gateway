import { parseAsyncTaskUuid, refundUsageCharge } from "@gateway/billing";
import {
  asyncTaskOperationSchema,
  asyncTaskRefundEligibilitySchema,
  asyncTaskStatusSchema,
  GatewayError,
  resolveAsyncTaskInputSchema,
  usageChargeStatusSchema,
  type InferenceLogAttemptContract,
} from "@gateway/contracts";
import { formatCsvDocument, type CsvCellValue } from "@gateway/payments";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const adminRequestLogsQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
    model: z.string().trim().min(1).max(150).optional(),
    model_public_id: z.string().trim().min(1).max(150).optional(),
    channel_id: z.uuid().optional(),
    operation: z.string().trim().min(1).max(64).optional(),
    status: z.coerce.number().int().min(100).max(599).optional(),
    http_status: z.coerce.number().int().min(100).max(599).optional(),
    error_code: z.string().trim().min(1).max(128).optional(),
    request_id: z.uuid().optional(),
    response_id: z.string().trim().min(1).max(256).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_started_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
    before_request_id: z.uuid().optional(),
  })
  .strict()
  .refine(
    (q) =>
      (q.before_started_at === undefined) === ((q.before_id ?? q.before_request_id) === undefined),
    {
      message: "before_started_at and before_id must be provided together",
    },
  );

const adminChargesQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
    model_id: z.uuid().optional(),
    channel_id: z.uuid().optional(),
    status: usageChargeStatusSchema.optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

const adminChargesExportQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    organization_id: z.uuid().optional(),
    model_id: z.uuid().optional(),
    channel_id: z.uuid().optional(),
    status: usageChargeStatusSchema.optional(),
    max_rows: z.coerce.number().int().min(1).max(50_000).default(10_000),
  })
  .strict();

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

type RawRequestLogRow = {
  request_id: string;
  started_at: string;
  charge_id: string | null;
  organization_id: string | null;
  organization_name: string | null;
  api_key_id: string | null;
  api_key_name?: string | null | undefined;
  api_key_prefix?: string | null | undefined;
  operation: string;
  model_public_id: string;
  channel_id: string | null;
  channel_name: string | null;
  http_status: number;
  duration_ms: number;
  ttft_ms: number | null;
  error_code: string | null;
  error_message: string | null;
  response_id: string | null;
  app_referer: string | null;
  app_title: string | null;
  tags: string[] | null;
  attempts: InferenceLogAttemptContract[] | string;
};

type RawAdminChargeRow = {
  id: string;
  request_id: string;
  created_at: string;
  organization_id: string;
  organization_name: string | null;
  api_key_id: string | null;
  model_id: string;
  model_public_id: string | null;
  channel_id: string | null;
  channel_name: string | null;
  channel_key_id: string | null;
  operation: string;
  status: "SETTLED" | "ERROR";
  input_tokens: string;
  output_tokens: string;
  cache_read_tokens: string;
  cache_write_5m_tokens: string;
  cache_write_1h_tokens: string;
  reasoning_tokens: string;
  media_units: string;
  customer_currency: string;
  customer_cost_atoms: string;
  sub_deducted_atoms: string;
  grant_deducted_atoms: string;
  cash_deducted_atoms: string;
  refunded_atoms: string;
  supplier_currency: string;
  supplier_cost_atoms: string;
  supplier_cost_usd_atoms: string;
  subsidy_atoms: string;
  fx_rate_snapshot: string | null;
  pricing_snapshot: Record<string, unknown> | string | null;
  member_user_id: string | null;
  response_id: string | null;
  latency_ms: number;
  ttft_ms: number | null;
  error_code: string | null;
};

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
};

const ADMIN_CHARGE_CSV_COLUMNS = [
  "id",
  "request_id",
  "created_at",
  "organization_id",
  "organization_name",
  "api_key_id",
  "model_id",
  "model_public_id",
  "channel_id",
  "channel_name",
  "operation",
  "status",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "reasoning_tokens",
  "media_units",
  "customer_currency",
  "customer_cost_atoms",
  "sub_deducted_atoms",
  "grant_deducted_atoms",
  "cash_deducted_atoms",
  "refunded_atoms",
  "supplier_currency",
  "supplier_cost_atoms",
  "supplier_cost_usd_atoms",
  "subsidy_atoms",
  "latency_ms",
  "ttft_ms",
  "error_code",
] as const;

function mapRequestLog(row: RawRequestLogRow) {
  return {
    ...row,
    tags: Array.isArray(row.tags) ? row.tags : [],
    attempts: parseJsonField<InferenceLogAttemptContract[]>(row.attempts, []),
  };
}

function mapAdminCharge(row: RawAdminChargeRow) {
  return {
    ...row,
    pricing_snapshot:
      row.pricing_snapshot === null || row.pricing_snapshot === undefined
        ? null
        : parseJsonField<Record<string, unknown> | null>(row.pricing_snapshot, null),
  };
}

function mapAdminAsyncTask(row: RawAdminAsyncTaskRow) {
  return {
    ...row,
    public_id: `task_${row.id}`,
    result_json:
      row.result_json === null || row.result_json === undefined
        ? null
        : parseJsonField<Record<string, unknown> | null>(row.result_json, null),
  };
}

function assertDateBounds(from?: string, to?: string, maxDays = 93): void {
  if (!from || !to) return;
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (fromMs > toMs) {
    throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
  }
  if (toMs - fromMs > maxDays * 86_400_000) {
    throw new GatewayError(400, "invalid_date_range", `Date range cannot exceed ${maxDays} days`);
  }
}

export function registerAdminObservabilityRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/request-logs", requireAdmin, async (c) => {
    const query = parseQuery(c, adminRequestLogsQuerySchema);
    assertDateBounds(query.from, query.to, 93);
    const modelFilter = query.model ?? query.model_public_id ?? null;
    const statusFilter = query.status ?? query.http_status ?? null;
    const beforeId = query.before_id ?? query.before_request_id ?? null;

    const rows = await deps.db<RawRequestLogRow[]>`
      SELECT
        l.request_id,
        to_char(l.started_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS started_at,
        l.charge_id,
        l.organization_id,
        o.name AS organization_name,
        l.api_key_id,
        l.operation,
        l.model_public_id,
        l.channel_id,
        ch.name AS channel_name,
        l.http_status,
        l.duration_ms,
        l.ttft_ms,
        l.error_code,
        l.error_message,
        l.response_id,
        l.app_referer,
        l.app_title,
        l.tags,
        l.attempts
      FROM public.inference_request_logs l
      LEFT JOIN public.organizations o ON o.id = l.organization_id
      LEFT JOIN public.channels ch ON ch.id = l.channel_id
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR l.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.api_key_id ?? null}::uuid IS NULL OR l.api_key_id = ${query.api_key_id ?? null}::uuid)
        AND (${modelFilter}::text IS NULL OR l.model_public_id = ${modelFilter}::text)
        AND (${query.channel_id ?? null}::uuid IS NULL OR l.channel_id = ${query.channel_id ?? null}::uuid)
        AND (${query.operation ?? null}::text IS NULL OR l.operation = ${query.operation ?? null}::text)
        AND (${statusFilter}::integer IS NULL OR l.http_status = ${statusFilter}::integer)
        AND (${query.error_code ?? null}::text IS NULL OR l.error_code = ${query.error_code ?? null}::text)
        AND (${query.request_id ?? null}::uuid IS NULL OR l.request_id = ${query.request_id ?? null}::uuid)
        AND (${query.response_id ?? null}::text IS NULL OR l.response_id = ${query.response_id ?? null}::text)
        AND (${query.from ?? null}::timestamptz IS NULL OR l.started_at >= ${query.from ?? null}::timestamptz)
        AND (${query.to ?? null}::timestamptz IS NULL OR l.started_at <= ${query.to ?? null}::timestamptz)
        AND (
          ${query.before_started_at ?? null}::timestamptz IS NULL
          OR (l.started_at, l.request_id) < (${query.before_started_at ?? null}::timestamptz, ${beforeId}::uuid)
        )
      ORDER BY l.started_at DESC, l.request_id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map(mapRequestLog);
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last
          ? {
              before_started_at: last.started_at,
              before_id: last.request_id,
              before_request_id: last.request_id,
            }
          : null,
    });
  });

  app.get("/admin/v1/request-logs/:requestId", requireAdmin, async (c) => {
    const requestId = requireUuid(c.req.param("requestId"), "requestId");
    const [logRow] = await deps.db<RawRequestLogRow[]>`
      SELECT
        l.request_id,
        to_char(l.started_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS started_at,
        l.charge_id,
        l.organization_id,
        o.name AS organization_name,
        l.api_key_id,
        k.name AS api_key_name,
        k.key_prefix AS api_key_prefix,
        l.operation,
        l.model_public_id,
        l.channel_id,
        ch.name AS channel_name,
        l.http_status,
        l.duration_ms,
        l.ttft_ms,
        l.error_code,
        l.error_message,
        l.response_id,
        l.app_referer,
        l.app_title,
        l.tags,
        l.attempts
      FROM public.inference_request_logs l
      LEFT JOIN public.organizations o ON o.id = l.organization_id
      LEFT JOIN public.channels ch ON ch.id = l.channel_id
      LEFT JOIN public.api_keys k ON k.id = l.api_key_id
      WHERE l.request_id = ${requestId}::uuid
      ORDER BY l.started_at DESC
      LIMIT 1
    `;
    if (!logRow) {
      throw new GatewayError(404, "request_log_not_found", "Request log not found");
    }

    const [chargeRow] = await deps.db<RawAdminChargeRow[]>`
      SELECT
        uc.id,
        uc.request_id,
        to_char(uc.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        uc.organization_id,
        o.name AS organization_name,
        uc.api_key_id,
        uc.model_id,
        m.public_id AS model_public_id,
        uc.channel_id,
        ch.name AS channel_name,
        uc.channel_key_id,
        uc.operation,
        uc.status,
        uc.input_tokens::text,
        uc.output_tokens::text,
        uc.cache_read_tokens::text,
        uc.cache_write_5m_tokens::text,
        uc.cache_write_1h_tokens::text,
        uc.reasoning_tokens::text,
        uc.media_units::text,
        uc.customer_currency,
        uc.customer_cost_atoms::text,
        uc.sub_deducted_atoms::text,
        uc.grant_deducted_atoms::text,
        uc.cash_deducted_atoms::text,
        uc.refunded_atoms::text,
        uc.supplier_currency,
        uc.supplier_cost_atoms::text,
        uc.supplier_cost_usd_atoms::text,
        uc.subsidy_atoms::text,
        uc.fx_rate_snapshot::text,
        uc.pricing_snapshot,
        uc.member_user_id,
        uc.response_id,
        uc.latency_ms,
        uc.ttft_ms,
        uc.error_code
      FROM public.usage_charges uc
      LEFT JOIN public.organizations o ON o.id = uc.organization_id
      LEFT JOIN public.models m ON m.id = uc.model_id
      LEFT JOIN public.channels ch ON ch.id = uc.channel_id
      WHERE (${logRow.charge_id}::uuid IS NOT NULL AND uc.id = ${logRow.charge_id}::uuid)
         OR uc.request_id = ${requestId}::uuid
      ORDER BY uc.created_at DESC
      LIMIT 1
    `;

    return c.json({
      request_log: mapRequestLog(logRow),
      charge: chargeRow ? mapAdminCharge(chargeRow) : null,
    });
  });

  app.get("/admin/v1/charges", requireAdmin, async (c) => {
    const query = parseQuery(c, adminChargesQuerySchema);
    assertDateBounds(query.from, query.to, 93);

    const rows = await deps.db<RawAdminChargeRow[]>`
      SELECT
        uc.id,
        uc.request_id,
        to_char(uc.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        uc.organization_id,
        o.name AS organization_name,
        uc.api_key_id,
        uc.model_id,
        m.public_id AS model_public_id,
        uc.channel_id,
        ch.name AS channel_name,
        uc.channel_key_id,
        uc.operation,
        uc.status,
        uc.input_tokens::text,
        uc.output_tokens::text,
        uc.cache_read_tokens::text,
        uc.cache_write_5m_tokens::text,
        uc.cache_write_1h_tokens::text,
        uc.reasoning_tokens::text,
        uc.media_units::text,
        uc.customer_currency,
        uc.customer_cost_atoms::text,
        uc.sub_deducted_atoms::text,
        uc.grant_deducted_atoms::text,
        uc.cash_deducted_atoms::text,
        uc.refunded_atoms::text,
        uc.supplier_currency,
        uc.supplier_cost_atoms::text,
        uc.supplier_cost_usd_atoms::text,
        uc.subsidy_atoms::text,
        uc.fx_rate_snapshot::text,
        uc.pricing_snapshot,
        uc.member_user_id,
        uc.response_id,
        uc.latency_ms,
        uc.ttft_ms,
        uc.error_code
      FROM public.usage_charges uc
      LEFT JOIN public.organizations o ON o.id = uc.organization_id
      LEFT JOIN public.models m ON m.id = uc.model_id
      LEFT JOIN public.channels ch ON ch.id = uc.channel_id
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR uc.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.api_key_id ?? null}::uuid IS NULL OR uc.api_key_id = ${query.api_key_id ?? null}::uuid)
        AND (${query.model_id ?? null}::uuid IS NULL OR uc.model_id = ${query.model_id ?? null}::uuid)
        AND (${query.channel_id ?? null}::uuid IS NULL OR uc.channel_id = ${query.channel_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR uc.status = ${query.status ?? null}::text)
        AND (${query.from ?? null}::timestamptz IS NULL OR uc.created_at >= ${query.from ?? null}::timestamptz)
        AND (${query.to ?? null}::timestamptz IS NULL OR uc.created_at <= ${query.to ?? null}::timestamptz)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (uc.created_at, uc.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY uc.created_at DESC, uc.id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map(mapAdminCharge);
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.created_at, before_id: last.id } : null,
    });
  });

  app.get("/admin/v1/charges/export.csv", requireAdmin, async (c) => {
    const query = parseQuery(c, adminChargesExportQuerySchema);
    assertDateBounds(query.from, query.to, 93);

    const rows = await deps.db<Record<string, CsvCellValue>[]>`
      SELECT
        uc.id,
        uc.request_id,
        to_char(uc.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        uc.organization_id,
        o.name AS organization_name,
        uc.api_key_id,
        uc.model_id,
        m.public_id AS model_public_id,
        uc.channel_id,
        ch.name AS channel_name,
        uc.operation,
        uc.status,
        uc.input_tokens::text,
        uc.output_tokens::text,
        uc.cache_read_tokens::text,
        uc.cache_write_5m_tokens::text,
        uc.cache_write_1h_tokens::text,
        uc.reasoning_tokens::text,
        uc.media_units::text,
        uc.customer_currency,
        uc.customer_cost_atoms::text,
        uc.sub_deducted_atoms::text,
        uc.grant_deducted_atoms::text,
        uc.cash_deducted_atoms::text,
        uc.refunded_atoms::text,
        uc.supplier_currency,
        uc.supplier_cost_atoms::text,
        uc.supplier_cost_usd_atoms::text,
        uc.subsidy_atoms::text,
        uc.latency_ms,
        uc.ttft_ms,
        uc.error_code
      FROM public.usage_charges uc
      LEFT JOIN public.organizations o ON o.id = uc.organization_id
      LEFT JOIN public.models m ON m.id = uc.model_id
      LEFT JOIN public.channels ch ON ch.id = uc.channel_id
      WHERE uc.created_at >= ${query.from}::timestamptz
        AND uc.created_at <= ${query.to}::timestamptz
        AND (${query.organization_id ?? null}::uuid IS NULL OR uc.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.model_id ?? null}::uuid IS NULL OR uc.model_id = ${query.model_id ?? null}::uuid)
        AND (${query.channel_id ?? null}::uuid IS NULL OR uc.channel_id = ${query.channel_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR uc.status = ${query.status ?? null}::text)
      ORDER BY uc.created_at DESC, uc.id DESC
      LIMIT ${query.max_rows}
    `;

    const csv = formatCsvDocument(
      ADMIN_CHARGE_CSV_COLUMNS,
      rows.map((row) => ADMIN_CHARGE_CSV_COLUMNS.map((col) => row[col] ?? "")),
    );
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="charges-export.csv"',
      },
    });
  });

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

    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map(mapAdminAsyncTask);
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.created_at, before_id: last.id } : null,
    });
  });

  app.post("/admin/v1/async-tasks/:taskId/resolve", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
    if (!taskUuid) {
      throw new GatewayError(400, "invalid_task_id", "Invalid async task identifier");
    }
    const input = await parseJsonBody(c, resolveAsyncTaskInputSchema);
    const isRefund = input.action === "REFUND" || input.action === "APPROVE_REFUND";
    const ip = getClientIp(c);

    if (!isRefund) {
      const denied = await deps.db.begin("isolation level read committed", async (tx) => {
        const [existing] = await tx<{ id: string; refund_eligibility: string }[]>`
          SELECT id, refund_eligibility
          FROM public.async_tasks
          WHERE id = ${taskUuid}::uuid
          FOR UPDATE
        `;
        if (!existing) {
          throw new GatewayError(404, "async_task_not_found", "Async task not found");
        }
        if (existing.refund_eligibility !== "MANUAL_REVIEW") {
          throw new GatewayError(
            409,
            "async_task_already_resolved",
            `Async task refund eligibility is already ${existing.refund_eligibility}`,
          );
        }
        const [updated] = await tx<RawAdminAsyncTaskRow[]>`
          UPDATE public.async_tasks
          SET refund_eligibility = 'DENIED_POLICY_OR_CLIENT', updated_at = now()
          WHERE id = ${taskUuid}::uuid AND refund_eligibility = 'MANUAL_REVIEW'
          RETURNING
            id, request_id, charge_id, organization_id, NULL::text AS organization_name,
            api_key_id, channel_id, channel_key_id, model_public_id, operation,
            upstream_task_id, status, user_cancelled, upstream_billed, failure_category,
            refund_eligibility, refund_tx_id, result_json,
            NULL::text AS charge_currency, NULL::text AS charge_cost_atoms, NULL::text AS charge_refunded_atoms,
            to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at,
            to_char(completed_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS completed_at
        `;
        if (!updated) {
          throw new GatewayError(
            409,
            "async_task_already_resolved",
            "Async task was already resolved",
          );
        }
        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          action: "async_task.resolve.deny",
          targetType: "async_task",
          targetId: taskUuid,
          payload: { reason: input.reason },
          ip,
        });
        return mapAdminAsyncTask(updated);
      });

      return c.json({
        task: denied,
        action: "DENY",
        refunded: false,
        refunded_atoms: "0",
        transaction_id: null,
      });
    }

    const [taskProbe] = await deps.db<
      { id: string; charge_id: string | null; refund_eligibility: string }[]
    >`
      SELECT id, charge_id, refund_eligibility
      FROM public.async_tasks
      WHERE id = ${taskUuid}::uuid
    `;
    if (!taskProbe) {
      throw new GatewayError(404, "async_task_not_found", "Async task not found");
    }
    if (taskProbe.refund_eligibility !== "MANUAL_REVIEW") {
      throw new GatewayError(
        409,
        "async_task_already_resolved",
        `Async task refund eligibility is already ${taskProbe.refund_eligibility}`,
      );
    }
    if (!taskProbe.charge_id) {
      throw new GatewayError(409, "async_task_no_charge", "Async task has no associated charge");
    }

    const [chargeProbe] = await deps.db<
      { id: string; customer_cost_atoms: string; refunded_atoms: string }[]
    >`
      SELECT id, customer_cost_atoms::text, refunded_atoms::text
      FROM public.usage_charges
      WHERE id = ${taskProbe.charge_id}::uuid
      LIMIT 1
    `;
    if (!chargeProbe) {
      throw new GatewayError(404, "charge_not_found", "Associated usage charge not found");
    }
    const refundableAtoms =
      BigInt(chargeProbe.customer_cost_atoms) - BigInt(chargeProbe.refunded_atoms);
    if (refundableAtoms <= 0n) {
      throw new GatewayError(409, "charge_already_refunded", "Charge has already been refunded");
    }

    const refundResult = await refundUsageCharge(deps.db, deps.quotaGuard, {
      chargeId: chargeProbe.id,
      amountAtoms: refundableAtoms,
      idempotencyKey: `async_refund:${taskProbe.id}`,
      reason: `Manual review refund: ${input.reason}`,
      actorUserId: auth.user.id,
      ip,
    });

    const updatedTask = await deps.db.begin("isolation level read committed", async (tx) => {
      const [updated] = await tx<RawAdminAsyncTaskRow[]>`
        UPDATE public.async_tasks
        SET
          refund_eligibility = 'AUTO_REFUNDED',
          refund_tx_id = ${refundResult.transactionId}::uuid,
          updated_at = now()
        WHERE id = ${taskUuid}::uuid
          AND refund_eligibility = 'MANUAL_REVIEW'
        RETURNING
          id, request_id, charge_id, organization_id, NULL::text AS organization_name,
          api_key_id, channel_id, channel_key_id, model_public_id, operation,
          upstream_task_id, status, user_cancelled, upstream_billed, failure_category,
          refund_eligibility, refund_tx_id, result_json,
          NULL::text AS charge_currency, NULL::text AS charge_cost_atoms, NULL::text AS charge_refunded_atoms,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at,
          to_char(completed_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS completed_at
      `;
      if (!updated) {
        throw new GatewayError(
          409,
          "async_task_already_resolved",
          "Async task was already resolved",
        );
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "async_task.resolve.refund",
        targetType: "async_task",
        targetId: taskUuid,
        payload: {
          charge_id: chargeProbe.id,
          amount_atoms: refundableAtoms.toString(),
          transaction_id: refundResult.transactionId,
          reason: input.reason,
        },
        ip,
      });
      return mapAdminAsyncTask(updated);
    });

    return c.json({
      task: updatedTask,
      action: "REFUND",
      refunded: refundResult.applied,
      refunded_atoms: refundableAtoms.toString(),
      transaction_id: refundResult.transactionId,
      cash_refund_atoms: refundResult.cashRefundAtoms.toString(),
      grant_refund_atoms: refundResult.grantRefundAtoms.toString(),
    });
  });
}
