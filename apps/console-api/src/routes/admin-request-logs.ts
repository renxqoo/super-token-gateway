import { GatewayError, type InferenceLogAttemptContract } from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  assertDateBounds,
  parseJsonField,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { mapAdminCharge, type RawAdminChargeRow } from "./admin-charges.ts";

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
  cursor_ts?: string | undefined;
};

function mapRequestLog(row: RawRequestLogRow) {
  const rest = { ...row };
  delete rest.cursor_ts;
  return {
    ...rest,
    tags: Array.isArray(rest.tags) ? rest.tags : [],
    attempts: parseJsonField<InferenceLogAttemptContract[]>(rest.attempts, []),
  };
}

export function registerAdminRequestLogRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/request-logs", requireAdmin, async (c) => {
    const query = parseQuery(c, adminRequestLogsQuerySchema);
    if (query.from && query.to) {
      assertDateBounds(query.from, query.to, 93);
    }
    const modelFilter = query.model ?? query.model_public_id ?? null;
    const statusFilter = query.status ?? query.http_status ?? null;
    const beforeId = query.before_id ?? query.before_request_id ?? null;

    const rows = await deps.db<RawRequestLogRow[]>`
      SELECT
        l.request_id,
        to_char(l.started_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS started_at,
        to_char(l.started_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts,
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

    const page = sliceCursorPage(
      rows,
      query.limit,
      (lastRaw) => ({
        before_started_at: lastRaw.cursor_ts ?? lastRaw.started_at,
        before_id: lastRaw.request_id,
        before_request_id: lastRaw.request_id,
      }),
      mapRequestLog,
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });

  app.get("/admin/v1/request-logs/:requestId", requireAdmin, async (c) => {
    const requestId = requireUuid(c.req.param("requestId"), "requestId");
    const [logRow] = await deps.db<RawRequestLogRow[]>`
      SELECT
        l.request_id,
        to_char(l.started_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS started_at,
        to_char(l.started_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts,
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
        COALESCE(ps.snapshot, uc.pricing_snapshot) AS pricing_snapshot,
        uc.member_user_id,
        uc.response_id,
        uc.latency_ms,
        uc.ttft_ms,
        uc.error_code
      FROM public.usage_charges uc
      LEFT JOIN public.organizations o ON o.id = uc.organization_id
      LEFT JOIN public.models m ON m.id = uc.model_id
      LEFT JOIN public.channels ch ON ch.id = uc.channel_id
      LEFT JOIN public.pricing_snapshots ps ON ps.id = uc.pricing_snapshot_id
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
}
