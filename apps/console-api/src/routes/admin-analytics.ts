import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  assertDateBounds,
  defaultUtcDateRange,
  parseJsonField,
  parseQuery,
  TS_ISO_FMT,
  utcDateRangeToBounds,
} from "../http.ts";
import {
  aggregateReportingTimeseries,
  capRawLogStartIso,
  loadReportingFxContext,
  type ReportingRollupRow,
} from "../lib/reporting-fx.ts";
import { createSessionMiddleware } from "../security.ts";

const analyticsTimeseriesQuerySchema = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    group_by: z.enum(["day", "model", "channel", "org", "currency"]).default("day"),
    include_internal: z.enum(["true", "false"]).optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ["to"],
    message: "to date must be on or after from date",
  });

type CountedRow = { total_count?: number | string | null | undefined };

function readTotalCount(rows: readonly CountedRow[]): number {
  if (rows.length === 0) return 0;
  const raw = rows[0]?.total_count;
  return raw !== undefined && raw !== null ? Number(raw) : rows.length;
}

export function registerAdminAnalyticsRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/overview/action-items", requireAdmin, async (c) => {
    const [unhealthyChannels, manualReviewTasks, openFindings, frozenDebtOrgs, pendingApps] =
      await Promise.all([
        deps.db<
          (CountedRow & {
            channel_id: string;
            channel_name: string;
            provider_preset: string;
            enabled: boolean;
            auto_disabled_reason: string | null;
            forced_status: string | null;
            enabled_keys: string;
            healthy_keys: string;
            cooled_keys: string;
          })[]
        >`
          SELECT
            count(*) OVER()::int AS total_count,
            c.id AS channel_id, c.name AS channel_name, c.provider_preset,
            c.enabled, c.auto_disabled_reason,
            CASE WHEN o.expires_at IS NULL OR o.expires_at > now() THEN o.forced_status ELSE NULL END AS forced_status,
            coalesce(k.enabled_keys, 0)::text AS enabled_keys,
            coalesce(k.healthy_keys, 0)::text AS healthy_keys,
            coalesce(k.cooled_keys, 0)::text AS cooled_keys
          FROM public.channels c
          LEFT JOIN public.channel_runtime_overrides o ON o.channel_id = c.id
          LEFT JOIN LATERAL (
            SELECT
              count(*) FILTER (WHERE enabled)::bigint AS enabled_keys,
              count(*) FILTER (WHERE enabled AND (cooldown_until IS NULL OR cooldown_until <= now()))::bigint AS healthy_keys,
              count(*) FILTER (WHERE enabled AND cooldown_until IS NOT NULL AND cooldown_until > now())::bigint AS cooled_keys
            FROM public.channel_keys WHERE channel_id = c.id
          ) k ON true
          WHERE c.auto_disabled_reason IS NOT NULL
             OR (c.enabled = true AND coalesce(k.enabled_keys, 0) > 0 AND coalesce(k.healthy_keys, 0) = 0)
             OR (o.channel_id IS NOT NULL AND (o.expires_at IS NULL OR o.expires_at > now()) AND o.forced_status IN ('DRAINING', 'DISABLED'))
          ORDER BY c.created_at DESC LIMIT 50
        `,
        deps.db<
          (CountedRow & {
            id: string;
            organization_id: string;
            organization_name: string | null;
            model_public_id: string;
            operation: string;
            status: string;
            failure_category: string | null;
            charge_id: string | null;
            created_at: string;
          })[]
        >`
          SELECT
            count(*) OVER()::int AS total_count,
            t.id, t.organization_id, o.name AS organization_name,
            t.model_public_id, t.operation, t.status, t.failure_category, t.charge_id,
            to_char(t.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
          FROM public.async_tasks t
          LEFT JOIN public.organizations o ON o.id = t.organization_id
          WHERE t.refund_eligibility = 'MANUAL_REVIEW' AND coalesce(o.is_internal, false) = false
          ORDER BY t.created_at DESC LIMIT 50
        `,
        deps.db<
          (CountedRow & {
            id: string;
            organization_id: string;
            organization_name: string | null;
            api_key_id: string | null;
            rule_code: string;
            severity: string;
            status: string;
            metrics: Record<string, unknown> | string;
            created_at: string;
          })[]
        >`
          SELECT
            count(*) OVER()::int AS total_count,
            f.id, f.organization_id, o.name AS organization_name,
            f.api_key_id, f.rule_code, f.severity, f.status, f.metrics,
            to_char(f.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
          FROM public.usage_monitor_findings f
          LEFT JOIN public.organizations o ON o.id = f.organization_id
          WHERE f.status = 'OPEN' AND coalesce(o.is_internal, false) = false
          ORDER BY f.created_at DESC LIMIT 50
        `,
        deps.db<
          (CountedRow & {
            organization_id: string;
            organization_name: string;
            slug: string;
            currency: string;
            cash_atoms: string;
            updated_at: string;
          })[]
        >`
          SELECT
            count(*) OVER()::int AS total_count,
            o.id AS organization_id, o.name AS organization_name, o.slug,
            w.currency, w.cash_atoms::text,
            to_char(w.updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
          FROM public.wallets w
          JOIN public.organizations o ON o.id = w.organization_id
          WHERE w.frozen_debt = true AND o.is_internal = false
          ORDER BY w.cash_atoms ASC LIMIT 50
        `,
        deps.db<
          (CountedRow & {
            id: string;
            company_name: string;
            settlement_currency: string;
            applicant_user_id: string;
            applicant_email: string;
            applicant_name: string;
            created_at: string;
          })[]
        >`
          SELECT
            count(*) OVER()::int AS total_count,
            a.id, a.company_name, a.settlement_currency, a.applicant_user_id,
            u.email AS applicant_email, u.name AS applicant_name,
            to_char(a.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
          FROM public.enterprise_applications a
          JOIN public.users u ON u.id = a.applicant_user_id
          WHERE a.status = 'PENDING'
          ORDER BY a.created_at ASC LIMIT 50
        `,
      ]);

    const counts = {
      unhealthy_channels: readTotalCount(unhealthyChannels),
      manual_review_async_tasks: readTotalCount(manualReviewTasks),
      open_usage_monitor_findings: readTotalCount(openFindings),
      frozen_debt_organizations: readTotalCount(frozenDebtOrgs),
      pending_enterprise_applications: readTotalCount(pendingApps),
    };

    return c.json({
      total_count: Object.values(counts).reduce((sum, n) => sum + n, 0),
      counts,
      unhealthy_channels: unhealthyChannels.map(({ total_count: _tc, ...ch }) => ({
        ...ch,
        enabled_keys: Number(ch.enabled_keys),
        healthy_keys: Number(ch.healthy_keys),
        cooled_keys: Number(ch.cooled_keys),
        issue: ch.auto_disabled_reason
          ? "auto_disabled"
          : ch.forced_status === "DRAINING" || ch.forced_status === "DISABLED"
            ? `runtime_${ch.forced_status.toLowerCase()}`
            : "all_keys_cooled",
      })),
      manual_review_async_tasks: manualReviewTasks.map(({ total_count: _tc, ...t }) => ({
        ...t,
        public_id: `task_${t.id}`,
      })),
      open_usage_monitor_findings: openFindings.map(({ total_count: _tc, ...f }) => ({
        ...f,
        metrics: parseJsonField<Record<string, unknown>>(f.metrics, {}),
      })),
      frozen_debt_organizations: frozenDebtOrgs.map(({ total_count: _tc, ...org }) => ({
        ...org,
        debt_atoms: (BigInt(org.cash_atoms) < 0n ? -BigInt(org.cash_atoms) : 0n).toString(),
      })),
      pending_enterprise_applications: pendingApps.map(({ total_count: _tc, ...item }) => item),
    });
  });

  app.get("/admin/v1/analytics/timeseries", requireAdmin, async (c) => {
    const query = parseQuery(c, analyticsTimeseriesQuerySchema);
    const defaults = defaultUtcDateRange(30);
    const from = query.from ?? defaults.from;
    const to = query.to ?? defaults.to;
    assertDateBounds(`${from}T00:00:00.000Z`, `${to}T00:00:00.000Z`, 366);
    const includeInternal = query.include_internal === "true";
    const { startIso, endExclusiveIso } = utcDateRangeToBounds(from, to);
    const rawLogStartIso = capRawLogStartIso(startIso, endExclusiveIso, 93);

    const [rollupRows, rejectedDayRows, fx] = await Promise.all([
      deps.db<ReportingRollupRow[]>`
        SELECT
          to_char(r.day, 'YYYY-MM-DD') AS day,
          r.organization_id, o.name AS organization_name, o.slug AS organization_slug,
          r.model_id, m.public_id AS model_public_id, m.display_name AS model_display_name,
          r.channel_id, ch.name AS channel_name, r.customer_currency,
          r.request_count::text, r.error_count::text,
          r.input_tokens::text, r.output_tokens::text,
          r.cache_read_tokens::text, r.reasoning_tokens::text,
          r.customer_cost_atoms::text, r.refunded_atoms::text,
          r.supplier_cost_usd_atoms::text, r.subsidy_atoms::text
        FROM public.usage_daily_rollups r
        LEFT JOIN public.organizations o ON o.id = r.organization_id
        LEFT JOIN public.models m ON m.id = r.model_id
        LEFT JOIN public.channels ch ON ch.id = r.channel_id
        WHERE r.day >= ${from}::date AND r.day <= ${to}::date
          AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
        ORDER BY r.day ASC
      `,
      deps.db<{ day: string; gateway_rejected_count: string }[]>`
        SELECT
          to_char(l.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
          count(*)::text AS gateway_rejected_count
        FROM public.inference_request_logs l
        LEFT JOIN public.organizations o ON o.id = l.organization_id
        WHERE l.http_status >= 400 AND l.charge_id IS NULL
          AND l.started_at >= ${rawLogStartIso}::timestamptz
          AND l.started_at < ${endExclusiveIso}::timestamptz
          AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
        GROUP BY 1 ORDER BY 1 ASC
      `,
      loadReportingFxContext(deps.db),
    ]);

    const aggregated = aggregateReportingTimeseries({
      rollupRows,
      rejectedDayRows,
      groupBy: query.group_by,
      fx,
    });

    return c.json({
      from,
      to,
      group_by: query.group_by,
      reporting_base_currency: fx.reportingBaseCurrency,
      ...aggregated,
    });
  });
}
