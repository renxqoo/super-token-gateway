import { usageChargeStatusSchema } from "@gateway/contracts";
import { formatCsvDocument, type CsvCellValue } from "@gateway/payments";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  assertDateBounds,
  parseJsonField,
  parseQuery,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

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

export type RawAdminChargeRow = {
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
  cursor_ts?: string | undefined;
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

export function mapAdminCharge(row: RawAdminChargeRow) {
  const rest = { ...row };
  delete rest.cursor_ts;
  return {
    ...rest,
    pricing_snapshot:
      rest.pricing_snapshot === null || rest.pricing_snapshot === undefined
        ? null
        : parseJsonField<Record<string, unknown> | null>(rest.pricing_snapshot, null),
  };
}

export function registerAdminChargeRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/charges", requireAdmin, async (c) => {
    const query = parseQuery(c, adminChargesQuerySchema);
    if (query.from && query.to) {
      assertDateBounds(query.from, query.to, 93);
    }

    const rows = await deps.db<RawAdminChargeRow[]>`
      SELECT
        uc.id,
        uc.request_id,
        to_char(uc.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(uc.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts,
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

    const page = sliceCursorPage(
      rows,
      query.limit,
      (lastRaw) => ({
        before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at,
        before_id: lastRaw.id,
      }),
      mapAdminCharge,
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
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
}
