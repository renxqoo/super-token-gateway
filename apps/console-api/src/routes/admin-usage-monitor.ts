import { runUsageMonitorEvaluation } from "@gateway/billing";
import {
  GatewayError,
  positiveAtomsSchema,
  updateUsageMonitorFindingInputSchema,
  usageMonitorFindingsQuerySchema,
  type UsageMonitorFindingView,
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseOptionalJsonBody,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { registerAdminOrgAllocationRoutes } from "./admin-org-allocations.ts";

const usageMonitorReplaySchema = z
  .object({
    now_ms: z.number().int().positive().optional(),
    lookback_minutes: z.number().int().min(1).max(1_440).optional(),
    error_burst_threshold: z.number().int().min(1).max(1_000_000).optional(),
    spend_spike_multiplier: z.number().min(1).max(1_000).optional(),
    spend_spike_min_atoms: positiveAtomsSchema.optional(),
    high_reject_rate_bps: z.number().int().min(100).max(10_000).optional(),
    high_reject_min_requests: z.number().int().min(1).max(1_000_000).optional(),
    ip_block_burst_threshold: z.number().int().min(1).max(1_000_000).optional(),
  })
  .strict();

type RawFindingRow = Omit<UsageMonitorFindingView, "metrics"> & {
  metrics: Record<string, unknown> | string;
  organization_name?: string | null | undefined;
  organization_slug?: string | null | undefined;
  organization_currency?: string | null | undefined;
  organization_is_internal?: boolean | null | undefined;
  api_key_name?: string | null | undefined;
  api_key_prefix?: string | null | undefined;
  cursor_created_at?: string | undefined;
};

function mapFindingRow(row: RawFindingRow) {
  return {
    id: row.id,
    organization_id: row.organization_id,
    ...(row.organization_name !== undefined ? { organization_name: row.organization_name } : {}),
    ...(row.organization_slug !== undefined ? { organization_slug: row.organization_slug } : {}),
    ...(row.organization_currency !== undefined
      ? { organization_currency: row.organization_currency }
      : {}),
    ...(row.organization_is_internal !== undefined
      ? { organization_is_internal: Boolean(row.organization_is_internal) }
      : {}),
    api_key_id: row.api_key_id,
    ...(row.api_key_name !== undefined ? { api_key_name: row.api_key_name } : {}),
    ...(row.api_key_prefix !== undefined ? { api_key_prefix: row.api_key_prefix } : {}),
    rule_code: row.rule_code,
    severity: row.severity,
    status: row.status,
    window_start: row.window_start,
    window_end: row.window_end,
    metrics: parseJsonField<Record<string, unknown>>(row.metrics, {}),
    resolved_by_user_id: row.resolved_by_user_id,
    resolved_at: row.resolved_at,
    created_at: row.created_at,
  };
}

export function registerAdminUsageMonitorRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");
  registerAdminOrgAllocationRoutes(app, deps);

  app.get("/admin/v1/usage-monitor/findings", requireAdmin, async (c) => {
    const query = parseQuery(c, usageMonitorFindingsQuerySchema);
    const includeInternal = query.include_internal === true;
    const [rows, [countRow]] = await Promise.all([
      deps.db<RawFindingRow[]>`
        SELECT
          f.id,
          f.organization_id,
          o.name AS organization_name,
          o.slug AS organization_slug,
          o.settlement_currency AS organization_currency,
          coalesce(o.is_internal, false) AS organization_is_internal,
          f.api_key_id,
          k.name AS api_key_name,
          k.key_prefix AS api_key_prefix,
          f.rule_code,
          f.severity,
          f.status,
          to_char(f.window_start AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS window_start,
          to_char(f.window_end AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS window_end,
          f.metrics,
          f.resolved_by_user_id,
          to_char(f.resolved_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS resolved_at,
          to_char(f.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(f.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_created_at
        FROM public.usage_monitor_findings f
        LEFT JOIN public.organizations o ON o.id = f.organization_id
        LEFT JOIN public.api_keys k ON k.id = f.api_key_id
        WHERE (${query.organization_id ?? null}::uuid IS NULL OR f.organization_id = ${query.organization_id ?? null}::uuid)
          AND (${query.status ?? null}::text IS NULL OR f.status = ${query.status ?? null}::text)
          AND (${query.rule_code ?? null}::text IS NULL OR f.rule_code = ${query.rule_code ?? null}::text)
          AND (${query.severity ?? null}::text IS NULL OR f.severity = ${query.severity ?? null}::text)
          AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
          AND (
            ${query.before_created_at ?? null}::timestamptz IS NULL
            OR (f.created_at, f.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
          )
        ORDER BY f.created_at DESC, f.id DESC
        LIMIT ${query.limit + 1}
      `,
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.usage_monitor_findings f
        LEFT JOIN public.organizations o ON o.id = f.organization_id
        WHERE (${query.organization_id ?? null}::uuid IS NULL OR f.organization_id = ${query.organization_id ?? null}::uuid)
          AND (${query.status ?? null}::text IS NULL OR f.status = ${query.status ?? null}::text)
          AND (${query.rule_code ?? null}::text IS NULL OR f.rule_code = ${query.rule_code ?? null}::text)
          AND (${query.severity ?? null}::text IS NULL OR f.severity = ${query.severity ?? null}::text)
          AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
      `,
    ]);
    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({
        before_created_at: last.cursor_created_at ?? last.created_at,
        before_id: last.id,
      }),
      mapFindingRow,
    );
    return c.json({
      items: page.items,
      next_cursor: page.nextCursor,
      total: Number(countRow?.total ?? "0"),
    });
  });

  app.patch("/admin/v1/usage-monitor/findings/:findingId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const findingId = requireUuid(c.req.param("findingId"), "findingId");
    const input = await parseJsonBody(c, updateUsageMonitorFindingInputSchema);
    const ip = getClientIp(c);

    const finding = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] =
        input.status === "RESOLVED"
          ? await tx<RawFindingRow[]>`
              UPDATE public.usage_monitor_findings
              SET status = 'RESOLVED', resolved_by_user_id = ${auth.user.id}::uuid, resolved_at = now()
              WHERE id = ${findingId}::uuid
              RETURNING
                id,
                organization_id,
                api_key_id,
                rule_code,
                severity,
                status,
                to_char(window_start AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS window_start,
                to_char(window_end AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS window_end,
                metrics,
                resolved_by_user_id,
                to_char(resolved_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS resolved_at,
                to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
            `
          : await tx<RawFindingRow[]>`
              UPDATE public.usage_monitor_findings
              SET status = 'ACKNOWLEDGED', resolved_by_user_id = NULL, resolved_at = NULL
              WHERE id = ${findingId}::uuid
              RETURNING
                id,
                organization_id,
                api_key_id,
                rule_code,
                severity,
                status,
                to_char(window_start AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS window_start,
                to_char(window_end AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS window_end,
                metrics,
                resolved_by_user_id,
                to_char(resolved_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS resolved_at,
                to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
            `;
      if (!row) {
        throw new GatewayError(404, "finding_not_found", "Usage monitor finding not found");
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: row.organization_id,
        action: "usage_monitor_finding.update",
        targetType: "usage_monitor_finding",
        targetId: findingId,
        payload: { status: input.status, rule_code: row.rule_code },
        ip,
      });
      return mapFindingRow(row);
    });
    return c.json({ finding });
  });

  app.post("/admin/v1/usage-monitor/replay", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseOptionalJsonBody(c, usageMonitorReplaySchema, {});
    const summary = await runUsageMonitorEvaluation(deps.db, {
      nowMs: input.now_ms,
      lookbackMinutes: input.lookback_minutes,
      errorBurstThreshold: input.error_burst_threshold,
      spendSpikeMultiplier: input.spend_spike_multiplier,
      spendSpikeMinAtoms: input.spend_spike_min_atoms
        ? BigInt(input.spend_spike_min_atoms)
        : undefined,
      highRejectRateBps: input.high_reject_rate_bps,
      highRejectMinRequests: input.high_reject_min_requests,
      ipBlockBurstThreshold: input.ip_block_burst_threshold,
    });
    const windowsEvaluated = summary.windowsEvaluated ?? 1;
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      action: "usage_monitor.replay",
      targetType: "usage_monitor",
      targetId: "global",
      payload: {
        window_start: summary.windowStart,
        window_end: summary.windowEnd,
        lookback_minutes: input.lookback_minutes ?? 1,
        windows_evaluated: windowsEvaluated,
        findings_created: summary.findingsCreated,
      },
      ip: getClientIp(c),
    });
    return c.json({
      summary: {
        window_start: summary.windowStart,
        window_end: summary.windowEnd,
        windows_evaluated: windowsEvaluated,
        findings_created: summary.findingsCreated,
        error_burst_findings: summary.errorBurstFindings,
        spend_spike_findings: summary.spendSpikeFindings,
        high_reject_rate_findings: summary.highRejectRateFindings,
        ip_block_burst_findings: summary.ipBlockBurstFindings,
      },
    });
  });
}
