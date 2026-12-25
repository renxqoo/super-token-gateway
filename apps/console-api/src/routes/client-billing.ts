import { hydrateOrgBalance } from "@gateway/billing";
import {
  GatewayError,
  usageChargesQuerySchema,
  walletTransactionsQuerySchema,
  type UsageChargeView,
  type UsageDailyRollupView,
  type WalletGrantView,
  type WalletTransactionView,
} from "@gateway/contracts";
import type { SQL } from "bun";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  assertDateBounds,
  defaultUtcDateRange,
  parseJsonField,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  utcDateRangeToBounds,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { registerClientMarketplaceRoutes } from "./client-marketplace.ts";
import { requireOrgMember } from "./client-orgs.ts";

const usageSummaryQuerySchema = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    model_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ["to"],
    message: "to date must be on or after from date",
  });

const usageExportQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .strict();

type CustomerUsageChargeView = Omit<
  UsageChargeView,
  "channel_id" | "channel_key_id" | "supplier_cost_usd_atoms"
>;

type TxChargeItem = CustomerUsageChargeView & { model_public_id: string | null };

type CustomerUsageDailyRollupView = Omit<
  UsageDailyRollupView,
  "channel_id" | "supplier_cost_usd_atoms"
>;

type RawWalletTxRow = Omit<
  WalletTransactionView,
  "grant_breakdown" | "batch_count" | "batch_request_ids"
> & {
  grant_breakdown: WalletTransactionView["grant_breakdown"] | string;
  batch_count: number | null;
  batch_request_ids: string[] | null;
  cursor_ts?: string | undefined;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE_BATCH_IDEM_RE = /^ub:(\d+):/;

const TX_CHARGE_SELECT_COLUMNS = `
  uc.id,
  uc.request_id,
  to_char(uc.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at,
  uc.organization_id,
  uc.api_key_id,
  uc.model_id,
  m.public_id AS model_public_id,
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
  uc.fx_rate_snapshot::text,
  uc.latency_ms,
  uc.ttft_ms,
  uc.error_code
`;

export function parseUsageBatchWindow(
  idempotencyKey: string,
): { readonly startIso: string; readonly endIso: string } | null {
  const match = USAGE_BATCH_IDEM_RE.exec(idempotencyKey);
  if (!match) return null;
  const epochMin = Number(match[1]);
  if (!Number.isSafeInteger(epochMin) || epochMin < 0) return null;
  const startMs = epochMin * 60_000;
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(startMs + 60_000).toISOString(),
  };
}

async function queryChargesForTransaction(
  db: SQL,
  orgId: string,
  txRow: RawWalletTxRow,
  storedReqIds: readonly string[],
): Promise<TxChargeItem[]> {
  if (storedReqIds.length > 0) {
    return db.unsafe<TxChargeItem[]>(
      `SELECT ${TX_CHARGE_SELECT_COLUMNS}
       FROM public.usage_charges uc
       LEFT JOIN public.models m ON m.id = uc.model_id
       WHERE uc.organization_id = $1::uuid
         AND uc.request_id = ANY($2::uuid[])
       ORDER BY uc.created_at DESC, uc.id DESC
       LIMIT 100`,
      [orgId, [...storedReqIds]],
    );
  }
  if (txRow.kind === "USAGE_BATCH") {
    const win = parseUsageBatchWindow(txRow.idempotency_key);
    if (!win) return [];
    return db.unsafe<TxChargeItem[]>(
      `SELECT ${TX_CHARGE_SELECT_COLUMNS}
       FROM public.usage_charges uc
       LEFT JOIN public.models m ON m.id = uc.model_id
       WHERE uc.organization_id = $1::uuid
         AND uc.status = 'SETTLED'
         AND uc.created_at >= $2::timestamptz
         AND uc.created_at < $3::timestamptz
       ORDER BY uc.created_at DESC, uc.id DESC
       LIMIT 100`,
      [orgId, win.startIso, win.endIso],
    );
  }
  if (txRow.reference_id && UUID_PATTERN.test(txRow.reference_id)) {
    return db.unsafe<TxChargeItem[]>(
      `SELECT ${TX_CHARGE_SELECT_COLUMNS}
       FROM public.usage_charges uc
       LEFT JOIN public.models m ON m.id = uc.model_id
       WHERE uc.organization_id = $1::uuid
         AND (uc.id = $2::uuid OR uc.request_id = $2::uuid)
       ORDER BY uc.created_at DESC, uc.id DESC
       LIMIT 100`,
      [orgId, txRow.reference_id],
    );
  }
  return [];
}

export function registerClientBillingRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");
  registerClientMarketplaceRoutes(app, deps);

  app.get("/api/v1/orgs/:orgId/wallet", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);

    const [hydrated, redisState, walletMetaRows, grants] = await Promise.all([
      hydrateOrgBalance(deps.db, orgId),
      deps.quotaGuard.inspectOrgState(orgId).catch(() => null),
      deps.db<{ updated_at: string }[]>`
        SELECT to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.wallets
        WHERE organization_id = ${orgId}::uuid
      `,
      deps.db<WalletGrantView[]>`
        SELECT
          id,
          organization_id,
          currency,
          source,
          initial_atoms::text,
          remaining_atoms::text,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(expired_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expired_at,
          reference_id,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.wallet_grants
        WHERE organization_id = ${orgId}::uuid
          AND remaining_atoms > 0
          AND (expires_at IS NULL OR expires_at > now())
        ORDER BY expires_at ASC NULLS LAST, created_at ASC
      `,
    ]);

    const debtAtoms = hydrated.cashAtoms < 0n ? (-hydrated.cashAtoms).toString() : "0";
    const reservedAtoms = redisState ? redisState.reservedAtoms.toString() : "0";
    const updatedAt = walletMetaRows[0]?.updated_at ?? new Date().toISOString();
    return c.json({
      organization_id: hydrated.organizationId,
      currency: hydrated.currency,
      cash_atoms: hydrated.cashAtoms.toString(),
      grant_atoms: hydrated.grantAtoms.toString(),
      grant_remaining_atoms: hydrated.grantAtoms.toString(),
      subscription_atoms: hydrated.subscriptionAtoms.toString(),
      subscription_remaining_atoms: hydrated.subscriptionAtoms.toString(),
      available_atoms: hydrated.exactAvailAtoms.toString(),
      reserved_atoms: reservedAtoms,
      frozen_debt: hydrated.frozenDebt,
      debt_atoms: debtAtoms,
      balance_version: hydrated.balanceVersion.toString(),
      updated_at: updatedAt,
      grants,
    });
  });

  app.get("/api/v1/orgs/:orgId/transactions", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, walletTransactionsQuerySchema);

    const rows = await deps.db<RawWalletTxRow[]>`
      SELECT
        id,
        organization_id,
        idempotency_key,
        kind,
        currency,
        sub_delta_atoms::text,
        grant_delta_atoms::text,
        cash_delta_atoms::text,
        grant_breakdown,
        subscription_id,
        reference_type,
        reference_id,
        batch_count,
        batch_request_ids,
        balance_version::text,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts
      FROM public.wallet_transactions
      WHERE organization_id = ${orgId}::uuid
        AND (${query.kind ?? null}::text IS NULL OR kind = ${query.kind ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;

    const page = sliceCursorPage(
      rows,
      query.limit,
      (lastRaw) => ({
        before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at,
        before_id: lastRaw.id,
      }),
      (row) => {
        const rest = { ...row };
        delete rest.cursor_ts;
        return {
          ...rest,
          grant_breakdown: parseJsonField(row.grant_breakdown, []),
          batch_count: Math.max(1, Number(row.batch_count ?? 1)),
          batch_request_ids: Array.isArray(row.batch_request_ids)
            ? row.batch_request_ids.map(String)
            : [],
        };
      },
    );
    const rawItems = page.items;

    const legacyWindowsByStart = new Map<
      string,
      { readonly startIso: string; readonly endIso: string }
    >();
    for (const item of rawItems) {
      if (item.kind !== "USAGE_BATCH" || item.batch_request_ids.length > 0) continue;
      const win = parseUsageBatchWindow(item.idempotency_key);
      if (win && !legacyWindowsByStart.has(win.startIso)) {
        legacyWindowsByStart.set(win.startIso, win);
      }
    }

    const legacyByStart = new Map<
      string,
      { readonly totalCount: number; readonly requestIds: string[] }
    >();
    if (legacyWindowsByStart.size > 0) {
      const windows = [...legacyWindowsByStart.values()];
      const startIsos = windows.map((w) => w.startIso);
      const endIsos = windows.map((w) => w.endIso);
      let minStartMs = Date.parse(startIsos[0]!);
      let maxEndMs = Date.parse(endIsos[0]!);
      let minStartIso = startIsos[0]!;
      let maxEndIso = endIsos[0]!;
      for (let i = 1; i < windows.length; i++) {
        const sMs = Date.parse(startIsos[i]!);
        const eMs = Date.parse(endIsos[i]!);
        if (sMs < minStartMs) {
          minStartMs = sMs;
          minStartIso = startIsos[i]!;
        }
        if (eMs > maxEndMs) {
          maxEndMs = eMs;
          maxEndIso = endIsos[i]!;
        }
      }
      const legacyRows = await deps.db<
        { window_start: string; total_count: number; request_ids: string[] | null }[]
      >`
        WITH matched AS (
          SELECT
            w.start_iso AS window_start,
            uc.request_id,
            uc.created_at,
            uc.id,
            row_number() OVER (
              PARTITION BY w.start_iso
              ORDER BY uc.created_at DESC, uc.id DESC
            ) AS rn
          FROM unnest(
            ${deps.db.array(startIsos, "TEXT")},
            ${deps.db.array(endIsos, "TEXT")}
          ) AS w(start_iso, end_iso)
          JOIN public.usage_charges uc
            ON uc.organization_id = ${orgId}::uuid
            AND uc.status = 'SETTLED'
            AND uc.created_at >= w.start_iso::timestamptz
            AND uc.created_at < w.end_iso::timestamptz
          WHERE uc.created_at >= ${minStartIso}::timestamptz
            AND uc.created_at < ${maxEndIso}::timestamptz
        )
        SELECT
          window_start,
          count(*)::int AS total_count,
          coalesce(
            array_agg(request_id::text ORDER BY created_at DESC, id DESC) FILTER (WHERE rn <= 50),
            '{}'::text[]
          ) AS request_ids
        FROM matched
        GROUP BY window_start
      `;
      for (const row of legacyRows) {
        const totalCount = Number(row.total_count ?? 0);
        if (totalCount > 0) {
          legacyByStart.set(row.window_start, {
            totalCount,
            requestIds: Array.isArray(row.request_ids) ? row.request_ids.map(String) : [],
          });
        }
      }
    }

    const items: WalletTransactionView[] = rawItems.map((item) => {
      if (item.kind !== "USAGE_BATCH" || item.batch_request_ids.length > 0) {
        return item;
      }
      const win = parseUsageBatchWindow(item.idempotency_key);
      const legacy = win ? legacyByStart.get(win.startIso) : undefined;
      if (!legacy) return item;
      return {
        ...item,
        batch_count: legacy.totalCount,
        batch_request_ids: legacy.requestIds,
      };
    });

    return c.json({
      items,
      next_cursor: page.nextCursor,
    });
  });

  app.get("/api/v1/orgs/:orgId/transactions/:txId/charges", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const txId = requireUuid(c.req.param("txId"), "txId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);

    const [txRow] = await deps.db<RawWalletTxRow[]>`
      SELECT
        id,
        organization_id,
        idempotency_key,
        kind,
        currency,
        sub_delta_atoms::text,
        grant_delta_atoms::text,
        cash_delta_atoms::text,
        grant_breakdown,
        subscription_id,
        reference_type,
        reference_id,
        batch_count,
        batch_request_ids,
        balance_version::text,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.wallet_transactions
      WHERE id = ${txId}::uuid AND organization_id = ${orgId}::uuid
    `;
    if (!txRow) {
      throw new GatewayError(404, "transaction_not_found", "Wallet transaction not found");
    }

    const storedReqIds = Array.isArray(txRow.batch_request_ids)
      ? txRow.batch_request_ids.map(String).filter((id) => UUID_PATTERN.test(id))
      : [];
    const chargeRows = await queryChargesForTransaction(deps.db, orgId, txRow, storedReqIds);
    const resolvedReqIds =
      storedReqIds.length > 0
        ? storedReqIds
        : chargeRows.map((item) => item.request_id).slice(0, 50);
    const resolvedBatchCount =
      storedReqIds.length > 0
        ? Math.max(1, Number(txRow.batch_count ?? storedReqIds.length))
        : Math.max(1, Number(txRow.batch_count ?? 1), chargeRows.length);

    const transaction: WalletTransactionView = {
      ...txRow,
      grant_breakdown: parseJsonField(txRow.grant_breakdown, []),
      batch_count: resolvedBatchCount,
      batch_request_ids: resolvedReqIds,
    };

    return c.json({ transaction, items: chargeRows });
  });

  app.get("/api/v1/orgs/:orgId/usage", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, usageChargesQuerySchema);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;

    const nowMs = Date.now();
    const toIso = query.to ?? new Date(nowMs).toISOString();
    const fromIso = query.from ?? new Date(Date.parse(toIso) - 30 * 86_400_000).toISOString();
    assertDateBounds(fromIso, toIso, 93);

    const rows = await deps.db<(CustomerUsageChargeView & { cursor_ts?: string | undefined })[]>`
      SELECT
        id,
        request_id,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts,
        organization_id,
        api_key_id,
        model_id,
        operation,
        status,
        input_tokens::text,
        output_tokens::text,
        cache_read_tokens::text,
        cache_write_5m_tokens::text,
        cache_write_1h_tokens::text,
        reasoning_tokens::text,
        media_units::text,
        customer_currency,
        customer_cost_atoms::text,
        sub_deducted_atoms::text,
        grant_deducted_atoms::text,
        cash_deducted_atoms::text,
        refunded_atoms::text,
        fx_rate_snapshot::text,
        latency_ms,
        ttft_ms,
        error_code
      FROM public.usage_charges
      WHERE organization_id = ${orgId}::uuid
        AND (${memberFilter}::uuid IS NULL OR member_user_id = ${memberFilter}::uuid)
        AND created_at >= ${fromIso}::timestamptz
        AND created_at <= ${toIso}::timestamptz
        AND (${query.model_id ?? null}::uuid IS NULL OR model_id = ${query.model_id ?? null}::uuid)
        AND (${query.api_key_id ?? null}::uuid IS NULL OR api_key_id = ${query.api_key_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;

    const page = sliceCursorPage(
      rows,
      query.limit,
      (lastRaw) => ({
        before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at,
        before_id: lastRaw.id,
      }),
      (row): CustomerUsageChargeView => {
        const rest = { ...row };
        delete rest.cursor_ts;
        return rest;
      },
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });

  app.get("/api/v1/orgs/:orgId/usage/summary", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, usageSummaryQuerySchema);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;
    const defaults = defaultUtcDateRange(30);
    const from = query.from ?? defaults.from;
    const to = query.to ?? defaults.to;
    assertDateBounds(`${from}T00:00:00.000Z`, `${to}T00:00:00.000Z`, 93);
    const { startIso, endExclusiveIso } = utcDateRangeToBounds(from, to);

    const [rows, [rejectedRow]] = await Promise.all([
      memberFilter
        ? deps.db<CustomerUsageDailyRollupView[]>`
            SELECT
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
              organization_id,
              coalesce(api_key_id, '00000000-0000-0000-0000-000000000000'::uuid) AS api_key_id,
              model_id,
              customer_currency,
              count(*)::text AS request_count,
              count(*) FILTER (WHERE status = 'ERROR')::text AS error_count,
              coalesce(sum(input_tokens), 0)::text AS input_tokens,
              coalesce(sum(output_tokens), 0)::text AS output_tokens,
              coalesce(sum(cache_read_tokens), 0)::text AS cache_read_tokens,
              coalesce(sum(reasoning_tokens), 0)::text AS reasoning_tokens,
              coalesce(sum(customer_cost_atoms), 0)::text AS customer_cost_atoms,
              coalesce(sum(refunded_atoms), 0)::text AS refunded_atoms
            FROM public.usage_charges
            WHERE organization_id = ${orgId}::uuid
              AND member_user_id = ${memberFilter}::uuid
              AND created_at >= ${startIso}::timestamptz
              AND created_at < ${endExclusiveIso}::timestamptz
              AND (${query.model_id ?? null}::uuid IS NULL OR model_id = ${query.model_id ?? null}::uuid)
              AND (${query.api_key_id ?? null}::uuid IS NULL OR api_key_id = ${query.api_key_id ?? null}::uuid)
            GROUP BY 1, organization_id, coalesce(api_key_id, '00000000-0000-0000-0000-000000000000'::uuid), model_id, customer_currency
            ORDER BY day DESC, model_id ASC
          `
        : deps.db<CustomerUsageDailyRollupView[]>`
            SELECT
              to_char(day, 'YYYY-MM-DD') AS day,
              organization_id,
              api_key_id,
              model_id,
              customer_currency,
              sum(request_count)::text AS request_count,
              sum(error_count)::text AS error_count,
              sum(input_tokens)::text AS input_tokens,
              sum(output_tokens)::text AS output_tokens,
              sum(cache_read_tokens)::text AS cache_read_tokens,
              sum(reasoning_tokens)::text AS reasoning_tokens,
              sum(customer_cost_atoms)::text AS customer_cost_atoms,
              sum(refunded_atoms)::text AS refunded_atoms
            FROM public.usage_daily_rollups
            WHERE organization_id = ${orgId}::uuid
              AND day >= ${from}::date
              AND day <= ${to}::date
              AND (${query.model_id ?? null}::uuid IS NULL OR model_id = ${query.model_id ?? null}::uuid)
              AND (${query.api_key_id ?? null}::uuid IS NULL OR api_key_id = ${query.api_key_id ?? null}::uuid)
            GROUP BY day, organization_id, api_key_id, model_id, customer_currency
            ORDER BY day DESC, model_id ASC
          `,
      deps.db<{ gateway_rejected_count: string }[]>`
        SELECT count(*)::text AS gateway_rejected_count
        FROM public.inference_request_logs l
        WHERE l.organization_id = ${orgId}::uuid
          AND l.http_status >= 400
          AND l.charge_id IS NULL
          AND l.started_at >= ${startIso}::timestamptz
          AND l.started_at < ${endExclusiveIso}::timestamptz
          AND (${query.api_key_id ?? null}::uuid IS NULL OR l.api_key_id = ${query.api_key_id ?? null}::uuid)
          AND (
            ${query.model_id ?? null}::uuid IS NULL
            OR l.model_public_id = (
              SELECT m.public_id FROM public.models m WHERE m.id = ${query.model_id ?? null}::uuid
            )
          )
          AND (
            ${memberFilter}::uuid IS NULL
            OR l.api_key_id IN (
              SELECT id
              FROM public.api_keys
              WHERE organization_id = ${orgId}::uuid
                AND member_user_id = ${memberFilter}::uuid
            )
          )
      `,
    ]);

    let requestCount = 0n;
    let errorCount = 0n;
    let inputTokens = 0n;
    let outputTokens = 0n;
    let customerCostAtoms = 0n;
    let refundedAtoms = 0n;
    for (const row of rows) {
      requestCount += BigInt(row.request_count);
      errorCount += BigInt(row.error_count);
      inputTokens += BigInt(row.input_tokens);
      outputTokens += BigInt(row.output_tokens);
      customerCostAtoms += BigInt(row.customer_cost_atoms);
      refundedAtoms += BigInt(row.refunded_atoms);
    }
    const gatewayRejectedCount = BigInt(rejectedRow?.gateway_rejected_count ?? "0");
    return c.json({
      from,
      to,
      items: rows,
      totals: {
        request_count: requestCount.toString(),
        error_count: errorCount.toString(),
        gateway_rejected_count: gatewayRejectedCount.toString(),
        total_error_count: (errorCount + gatewayRejectedCount).toString(),
        input_tokens: inputTokens.toString(),
        output_tokens: outputTokens.toString(),
        customer_cost_atoms: customerCostAtoms.toString(),
        refunded_atoms: refundedAtoms.toString(),
        net_cost_atoms: (customerCostAtoms - refundedAtoms).toString(),
      },
    });
  });

  app.get("/api/v1/orgs/:orgId/usage/export.csv", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, usageExportQuerySchema);
    const csv = await deps.payments.exportUsageChargesCsv({
      organizationId: orgId,
      from: query.from,
      to: query.to,
    });
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="usage-${orgId}.csv"`,
      },
    });
  });
}
