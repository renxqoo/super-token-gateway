import { GatewayError } from "@gateway/contracts";
import {
  DEFAULT_CURRENCY_DECIMALS,
  type CurrencyDecimalsMap,
  type SettlementCurrency,
} from "@gateway/kernel";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  parseJsonField,
  parsePlatformSettingValue,
  parseQuery,
  TS_ISO_FMT,
  utcDateRangeToBounds,
} from "../http.ts";
import { convertSignedAtomsByActiveFx, type ActiveFxRow } from "../pricing-compiler.ts";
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

type RollupRawRow = {
  day: string;
  organization_id: string;
  organization_name: string | null;
  organization_slug: string | null;
  model_id: string;
  model_public_id: string | null;
  model_display_name: string | null;
  channel_id: string;
  channel_name: string | null;
  customer_currency: SettlementCurrency;
  request_count: string;
  error_count: string;
  input_tokens: string;
  output_tokens: string;
  cache_read_tokens: string;
  reasoning_tokens: string;
  customer_cost_atoms: string;
  refunded_atoms: string;
  supplier_cost_usd_atoms: string;
  subsidy_atoms: string;
};

type BreakdownAcc = {
  key: string;
  label: string;
  secondary_label: string | null;
  currency: string | null;
  request_count: bigint;
  error_count: bigint;
  input_tokens: bigint;
  output_tokens: bigint;
  cache_read_tokens: bigint;
  reasoning_tokens: bigint;
  customer_cost_atoms: bigint;
  refunded_atoms: bigint;
  supplier_cost_usd_atoms: bigint;
  subsidy_atoms: bigint;
  net_revenue_reporting_atoms: bigint;
  supplier_cost_reporting_atoms: bigint;
  subsidy_reporting_atoms: bigint;
};

function defaultDateWindow(days = 30): { from: string; to: string } {
  const now = new Date();
  return {
    from: new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
  };
}

function parsePositiveBigInt(raw: unknown, fallback: bigint): bigint {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return BigInt(raw);
  if (typeof raw === "string" && /^[1-9][0-9]*$/.test(raw.trim())) return BigInt(raw.trim());
  return fallback;
}

export function registerAdminAnalyticsRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/overview/action-items", requireAdmin, async (c) => {
    const [unhealthyChannels, manualReviewTasks, openFindings, frozenDebtOrgs, pendingApps] =
      await Promise.all([
        deps.db<
          {
            channel_id: string;
            channel_name: string;
            provider_preset: string;
            enabled: boolean;
            auto_disabled_reason: string | null;
            forced_status: string | null;
            enabled_keys: string;
            healthy_keys: string;
            cooled_keys: string;
          }[]
        >`
        SELECT
          c.id AS channel_id,
          c.name AS channel_name,
          c.provider_preset,
          c.enabled,
          c.auto_disabled_reason,
          CASE
            WHEN o.expires_at IS NULL OR o.expires_at > now() THEN o.forced_status
            ELSE NULL
          END AS forced_status,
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
          FROM public.channel_keys
          WHERE channel_id = c.id
        ) k ON true
        WHERE c.auto_disabled_reason IS NOT NULL
           OR (c.enabled = true AND coalesce(k.enabled_keys, 0) > 0 AND coalesce(k.healthy_keys, 0) = 0)
           OR (
             o.channel_id IS NOT NULL
             AND (o.expires_at IS NULL OR o.expires_at > now())
             AND o.forced_status IN ('DRAINING', 'DISABLED')
           )
        ORDER BY c.created_at DESC
        LIMIT 50
      `,
        deps.db<
          {
            id: string;
            organization_id: string;
            organization_name: string | null;
            model_public_id: string;
            operation: string;
            status: string;
            failure_category: string | null;
            charge_id: string | null;
            created_at: string;
          }[]
        >`
        SELECT
          t.id,
          t.organization_id,
          o.name AS organization_name,
          t.model_public_id,
          t.operation,
          t.status,
          t.failure_category,
          t.charge_id,
          to_char(t.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.async_tasks t
        LEFT JOIN public.organizations o ON o.id = t.organization_id
        WHERE t.refund_eligibility = 'MANUAL_REVIEW'
          AND coalesce(o.is_internal, false) = false
        ORDER BY t.created_at DESC
        LIMIT 50
      `,
        deps.db<
          {
            id: string;
            organization_id: string;
            organization_name: string | null;
            api_key_id: string | null;
            rule_code: string;
            severity: string;
            status: string;
            metrics: Record<string, unknown> | string;
            created_at: string;
          }[]
        >`
        SELECT
          f.id,
          f.organization_id,
          o.name AS organization_name,
          f.api_key_id,
          f.rule_code,
          f.severity,
          f.status,
          f.metrics,
          to_char(f.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.usage_monitor_findings f
        LEFT JOIN public.organizations o ON o.id = f.organization_id
        WHERE f.status = 'OPEN'
          AND coalesce(o.is_internal, false) = false
        ORDER BY f.created_at DESC
        LIMIT 50
      `,
        deps.db<
          {
            organization_id: string;
            organization_name: string;
            slug: string;
            currency: string;
            cash_atoms: string;
            updated_at: string;
          }[]
        >`
        SELECT
          o.id AS organization_id,
          o.name AS organization_name,
          o.slug,
          w.currency,
          w.cash_atoms::text,
          to_char(w.updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.wallets w
        JOIN public.organizations o ON o.id = w.organization_id
        WHERE w.frozen_debt = true
          AND o.is_internal = false
        ORDER BY w.cash_atoms ASC
        LIMIT 50
      `,
        deps.db<
          {
            id: string;
            company_name: string;
            settlement_currency: string;
            applicant_user_id: string;
            applicant_email: string;
            applicant_name: string;
            created_at: string;
          }[]
        >`
        SELECT
          a.id,
          a.company_name,
          a.settlement_currency,
          a.applicant_user_id,
          u.email AS applicant_email,
          u.name AS applicant_name,
          to_char(a.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.enterprise_applications a
        JOIN public.users u ON u.id = a.applicant_user_id
        WHERE a.status = 'PENDING'
        ORDER BY a.created_at ASC
        LIMIT 50
      `,
      ]);

    const mappedChannels = unhealthyChannels.map((ch) => ({
      channel_id: ch.channel_id,
      channel_name: ch.channel_name,
      provider_preset: ch.provider_preset,
      enabled: ch.enabled,
      auto_disabled_reason: ch.auto_disabled_reason,
      forced_status: ch.forced_status,
      enabled_keys: Number(ch.enabled_keys),
      healthy_keys: Number(ch.healthy_keys),
      cooled_keys: Number(ch.cooled_keys),
      issue: ch.auto_disabled_reason
        ? "auto_disabled"
        : ch.forced_status === "DRAINING" || ch.forced_status === "DISABLED"
          ? `runtime_${ch.forced_status.toLowerCase()}`
          : "all_keys_cooled",
    }));

    const mappedTasks = manualReviewTasks.map((t) => ({
      ...t,
      public_id: `task_${t.id}`,
    }));

    const mappedFindings = openFindings.map((f) => ({
      ...f,
      metrics: parseJsonField<Record<string, unknown>>(f.metrics, {}),
    }));

    const mappedDebtOrgs = frozenDebtOrgs.map((org) => ({
      ...org,
      debt_atoms: (BigInt(org.cash_atoms) < 0n ? -BigInt(org.cash_atoms) : 0n).toString(),
    }));

    const counts = {
      unhealthy_channels: mappedChannels.length,
      manual_review_async_tasks: mappedTasks.length,
      open_usage_monitor_findings: mappedFindings.length,
      frozen_debt_organizations: mappedDebtOrgs.length,
      pending_enterprise_applications: pendingApps.length,
    };

    return c.json({
      total_count:
        counts.unhealthy_channels +
        counts.manual_review_async_tasks +
        counts.open_usage_monitor_findings +
        counts.frozen_debt_organizations +
        counts.pending_enterprise_applications,
      counts,
      unhealthy_channels: mappedChannels,
      manual_review_async_tasks: mappedTasks,
      open_usage_monitor_findings: mappedFindings,
      frozen_debt_organizations: mappedDebtOrgs,
      pending_enterprise_applications: pendingApps,
    });
  });

  app.get("/admin/v1/analytics/timeseries", requireAdmin, async (c) => {
    const query = parseQuery(c, analyticsTimeseriesQuerySchema);
    const defaults = defaultDateWindow(30);
    const from = query.from ?? defaults.from;
    const to = query.to ?? defaults.to;
    const includeInternal = query.include_internal === "true";
    const spanDays = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (spanDays > 366) {
      throw new GatewayError(
        400,
        "invalid_date_range",
        "Analytics date range cannot exceed 366 days",
      );
    }

    const { startIso, endExclusiveIso } = utcDateRangeToBounds(from, to);

    const [rollupRows, rejectedDayRows, currencyRows, activeFxRows, settingRows] =
      await Promise.all([
        deps.db<RollupRawRow[]>`
          SELECT
            to_char(r.day, 'YYYY-MM-DD') AS day,
            r.organization_id,
            o.name AS organization_name,
            o.slug AS organization_slug,
            r.model_id,
            m.public_id AS model_public_id,
            m.display_name AS model_display_name,
            r.channel_id,
            ch.name AS channel_name,
            r.customer_currency,
            r.request_count::text,
            r.error_count::text,
            r.input_tokens::text,
            r.output_tokens::text,
            r.cache_read_tokens::text,
            r.reasoning_tokens::text,
            r.customer_cost_atoms::text,
            r.refunded_atoms::text,
            r.supplier_cost_usd_atoms::text,
            r.subsidy_atoms::text
          FROM public.usage_daily_rollups r
          LEFT JOIN public.organizations o ON o.id = r.organization_id
          LEFT JOIN public.models m ON m.id = r.model_id
          LEFT JOIN public.channels ch ON ch.id = r.channel_id
          WHERE r.day >= ${from}::date
            AND r.day <= ${to}::date
            AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
          ORDER BY r.day ASC
        `,
        deps.db<{ day: string; gateway_rejected_count: string }[]>`
          SELECT
            to_char(l.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
            count(*)::text AS gateway_rejected_count
          FROM public.inference_request_logs l
          LEFT JOIN public.organizations o ON o.id = l.organization_id
          WHERE l.http_status >= 400
            AND l.charge_id IS NULL
            AND l.started_at >= ${startIso}::timestamptz
            AND l.started_at < ${endExclusiveIso}::timestamptz
            AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
          GROUP BY 1
          ORDER BY 1 ASC
        `,
        deps.db<{ code: string; decimals: number }[]>`
        SELECT code, decimals FROM public.currencies ORDER BY code ASC
      `,
        deps.db<ActiveFxRow[]>`
        SELECT
          id, base_currency, quote_currency,
          rate_numerator::text, rate_denominator::text,
          to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
          to_char(effective_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_to
        FROM public.fx_rate_versions
        WHERE cancelled_at IS NULL
          AND effective_from <= now()
          AND (effective_to IS NULL OR effective_to > now())
        ORDER BY effective_from DESC, id ASC
      `,
        deps.db<{ key: string; value: unknown }[]>`
        SELECT key, value
        FROM public.platform_settings
        WHERE key IN ('points_per_usd', 'reporting_base_currency')
      `,
      ]);

    const settingsMap = new Map(
      settingRows.map((row) => [row.key, parsePlatformSettingValue(row.value)]),
    );
    const pointsPerUsd = parsePositiveBigInt(settingsMap.get("points_per_usd"), 1000n);
    const currencyDecimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
    for (const row of currencyRows) currencyDecimalsMutable[row.code] = Number(row.decimals);
    const currencyDecimals: CurrencyDecimalsMap = currencyDecimalsMutable;
    const rawBase = settingsMap.get("reporting_base_currency");
    const reportingBaseCurrency =
      typeof rawBase === "string" && Object.hasOwn(currencyDecimals, rawBase.trim().toUpperCase())
        ? rawBase.trim().toUpperCase()
        : "USD";

    const dayBuckets = new Map<
      string,
      {
        day: string;
        request_count: bigint;
        error_count: bigint;
        gateway_rejected_count: bigint;
        input_tokens: bigint;
        output_tokens: bigint;
        cache_read_tokens: bigint;
        reasoning_tokens: bigint;
        supplier_cost_usd_atoms: bigint;
        net_revenue_reporting_atoms: bigint;
        supplier_cost_reporting_atoms: bigint;
        subsidy_reporting_atoms: bigint;
        revenue_by_currency: Record<string, bigint>;
      }
    >();
    const groupMap = new Map<string, BreakdownAcc>();

    let totalRequests = 0n;
    let totalErrors = 0n;
    let totalGatewayRejected = 0n;
    let totalInputTokens = 0n;
    let totalOutputTokens = 0n;
    let totalSupplierUsd = 0n;
    let totalNetReporting = 0n;
    let totalSupplierReporting = 0n;
    let totalSubsidyReporting = 0n;

    for (const row of rollupRows) {
      const reqCount = BigInt(row.request_count);
      const errCount = BigInt(row.error_count);
      const inTok = BigInt(row.input_tokens);
      const outTok = BigInt(row.output_tokens);
      const cacheTok = BigInt(row.cache_read_tokens);
      const reasonTok = BigInt(row.reasoning_tokens);
      const gross = BigInt(row.customer_cost_atoms);
      const refunded = BigInt(row.refunded_atoms);
      const net = gross - refunded;
      const supplierUsd = BigInt(row.supplier_cost_usd_atoms);
      const subsidy = BigInt(row.subsidy_atoms);

      const netReporting =
        convertSignedAtomsByActiveFx({
          atoms: net,
          fromCurrency: row.customer_currency,
          toCurrency: reportingBaseCurrency,
          activeFxRows,
          currencyDecimals,
          pointsPerUsdFallback: pointsPerUsd,
        }) ?? 0n;
      const supplierReporting =
        convertSignedAtomsByActiveFx({
          atoms: supplierUsd,
          fromCurrency: "USD",
          toCurrency: reportingBaseCurrency,
          activeFxRows,
          currencyDecimals,
          pointsPerUsdFallback: pointsPerUsd,
        }) ?? 0n;
      const subsidyReporting =
        convertSignedAtomsByActiveFx({
          atoms: subsidy,
          fromCurrency: row.customer_currency,
          toCurrency: reportingBaseCurrency,
          activeFxRows,
          currencyDecimals,
          pointsPerUsdFallback: pointsPerUsd,
        }) ?? 0n;

      totalRequests += reqCount;
      totalErrors += errCount;
      totalInputTokens += inTok;
      totalOutputTokens += outTok;
      totalSupplierUsd += supplierUsd;
      totalNetReporting += netReporting;
      totalSupplierReporting += supplierReporting;
      totalSubsidyReporting += subsidyReporting;

      let d = dayBuckets.get(row.day);
      if (!d) {
        d = {
          day: row.day,
          request_count: 0n,
          error_count: 0n,
          gateway_rejected_count: 0n,
          input_tokens: 0n,
          output_tokens: 0n,
          cache_read_tokens: 0n,
          reasoning_tokens: 0n,
          supplier_cost_usd_atoms: 0n,
          net_revenue_reporting_atoms: 0n,
          supplier_cost_reporting_atoms: 0n,
          subsidy_reporting_atoms: 0n,
          revenue_by_currency: {},
        };
        dayBuckets.set(row.day, d);
      }
      d.request_count += reqCount;
      d.error_count += errCount;
      d.input_tokens += inTok;
      d.output_tokens += outTok;
      d.cache_read_tokens += cacheTok;
      d.reasoning_tokens += reasonTok;
      d.supplier_cost_usd_atoms += supplierUsd;
      d.net_revenue_reporting_atoms += netReporting;
      d.supplier_cost_reporting_atoms += supplierReporting;
      d.subsidy_reporting_atoms += subsidyReporting;
      d.revenue_by_currency[row.customer_currency] =
        (d.revenue_by_currency[row.customer_currency] ?? 0n) + net;

      let gKey: string;
      let gLabel: string;
      let gSecondary: string | null = null;
      let gCurrency: string | null = null;
      if (query.group_by === "day") {
        gKey = row.day;
        gLabel = row.day;
      } else if (query.group_by === "model") {
        gKey = row.model_id;
        gLabel = row.model_public_id ?? row.model_id;
        gSecondary = row.model_display_name;
      } else if (query.group_by === "channel") {
        gKey = row.channel_id;
        gLabel = row.channel_name ?? row.channel_id;
      } else if (query.group_by === "org") {
        gKey = row.organization_id;
        gLabel = row.organization_name ?? row.organization_id;
        gSecondary = row.organization_slug;
        gCurrency = row.customer_currency;
      } else {
        gKey = row.customer_currency;
        gLabel = row.customer_currency;
        gCurrency = row.customer_currency;
      }

      let acc = groupMap.get(gKey);
      if (!acc) {
        acc = {
          key: gKey,
          label: gLabel,
          secondary_label: gSecondary,
          currency: gCurrency,
          request_count: 0n,
          error_count: 0n,
          input_tokens: 0n,
          output_tokens: 0n,
          cache_read_tokens: 0n,
          reasoning_tokens: 0n,
          customer_cost_atoms: 0n,
          refunded_atoms: 0n,
          supplier_cost_usd_atoms: 0n,
          subsidy_atoms: 0n,
          net_revenue_reporting_atoms: 0n,
          supplier_cost_reporting_atoms: 0n,
          subsidy_reporting_atoms: 0n,
        };
        groupMap.set(gKey, acc);
      }
      acc.request_count += reqCount;
      acc.error_count += errCount;
      acc.input_tokens += inTok;
      acc.output_tokens += outTok;
      acc.cache_read_tokens += cacheTok;
      acc.reasoning_tokens += reasonTok;
      acc.customer_cost_atoms += gross;
      acc.refunded_atoms += refunded;
      acc.supplier_cost_usd_atoms += supplierUsd;
      acc.subsidy_atoms += subsidy;
      acc.net_revenue_reporting_atoms += netReporting;
      acc.supplier_cost_reporting_atoms += supplierReporting;
      acc.subsidy_reporting_atoms += subsidyReporting;
    }

    for (const rej of rejectedDayRows) {
      const count = BigInt(rej.gateway_rejected_count);
      totalGatewayRejected += count;
      let d = dayBuckets.get(rej.day);
      if (!d) {
        d = {
          day: rej.day,
          request_count: 0n,
          error_count: 0n,
          gateway_rejected_count: 0n,
          input_tokens: 0n,
          output_tokens: 0n,
          cache_read_tokens: 0n,
          reasoning_tokens: 0n,
          supplier_cost_usd_atoms: 0n,
          net_revenue_reporting_atoms: 0n,
          supplier_cost_reporting_atoms: 0n,
          subsidy_reporting_atoms: 0n,
          revenue_by_currency: {},
        };
        dayBuckets.set(rej.day, d);
      }
      d.gateway_rejected_count += count;
    }

    const timeseries = [...dayBuckets.values()]
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((d) => ({
        day: d.day,
        request_count: d.request_count.toString(),
        error_count: d.error_count.toString(),
        gateway_rejected_count: d.gateway_rejected_count.toString(),
        total_error_count: (d.error_count + d.gateway_rejected_count).toString(),
        input_tokens: d.input_tokens.toString(),
        output_tokens: d.output_tokens.toString(),
        cache_read_tokens: d.cache_read_tokens.toString(),
        reasoning_tokens: d.reasoning_tokens.toString(),
        supplier_cost_usd_atoms: d.supplier_cost_usd_atoms.toString(),
        net_revenue_reporting_atoms: d.net_revenue_reporting_atoms.toString(),
        supplier_cost_reporting_atoms: d.supplier_cost_reporting_atoms.toString(),
        gross_margin_reporting_atoms: (
          d.net_revenue_reporting_atoms - d.supplier_cost_reporting_atoms
        ).toString(),
        subsidy_reporting_atoms: d.subsidy_reporting_atoms.toString(),
        revenue_by_currency: Object.fromEntries(
          Object.entries(d.revenue_by_currency).map(([cur, val]) => [cur, val.toString()]),
        ),
      }));

    const breakdown = [...groupMap.values()]
      .sort((a, b) =>
        query.group_by === "day"
          ? a.key.localeCompare(b.key)
          : a.net_revenue_reporting_atoms > b.net_revenue_reporting_atoms
            ? -1
            : a.net_revenue_reporting_atoms < b.net_revenue_reporting_atoms
              ? 1
              : a.label.localeCompare(b.label),
      )
      .map((g) => ({
        key: g.key,
        label: g.label,
        secondary_label: g.secondary_label,
        currency: g.currency,
        request_count: g.request_count.toString(),
        error_count: g.error_count.toString(),
        input_tokens: g.input_tokens.toString(),
        output_tokens: g.output_tokens.toString(),
        cache_read_tokens: g.cache_read_tokens.toString(),
        reasoning_tokens: g.reasoning_tokens.toString(),
        customer_cost_atoms: g.customer_cost_atoms.toString(),
        refunded_atoms: g.refunded_atoms.toString(),
        net_revenue_atoms: (g.customer_cost_atoms - g.refunded_atoms).toString(),
        supplier_cost_usd_atoms: g.supplier_cost_usd_atoms.toString(),
        subsidy_atoms: g.subsidy_atoms.toString(),
        net_revenue_reporting_atoms: g.net_revenue_reporting_atoms.toString(),
        supplier_cost_reporting_atoms: g.supplier_cost_reporting_atoms.toString(),
        gross_margin_reporting_atoms: (
          g.net_revenue_reporting_atoms - g.supplier_cost_reporting_atoms
        ).toString(),
        subsidy_reporting_atoms: g.subsidy_reporting_atoms.toString(),
      }));

    return c.json({
      from,
      to,
      group_by: query.group_by,
      reporting_base_currency: reportingBaseCurrency,
      timeseries,
      breakdown,
      totals: {
        request_count: totalRequests.toString(),
        error_count: totalErrors.toString(),
        gateway_rejected_count: totalGatewayRejected.toString(),
        total_error_count: (totalErrors + totalGatewayRejected).toString(),
        input_tokens: totalInputTokens.toString(),
        output_tokens: totalOutputTokens.toString(),
        supplier_cost_usd_atoms: totalSupplierUsd.toString(),
        net_revenue_reporting_atoms: totalNetReporting.toString(),
        supplier_cost_reporting_atoms: totalSupplierReporting.toString(),
        gross_margin_reporting_atoms: (totalNetReporting - totalSupplierReporting).toString(),
        subsidy_reporting_atoms: totalSubsidyReporting.toString(),
      },
    });
  });
}
