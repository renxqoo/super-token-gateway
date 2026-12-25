import type { SettlementCurrency } from "@gateway/kernel";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  assertDateBounds,
  defaultUtcDateRange,
  parseQuery,
  utcDateRangeToBounds,
} from "../http.ts";
import { capRawLogStartIso, loadReportingFxContext } from "../lib/reporting-fx.ts";
import { createSessionMiddleware } from "../security.ts";

const dashboardQuerySchema = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    include_internal: z.enum(["true", "false"]).optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ["to"],
    message: "to date must be on or after from date",
  });

type CurrencyRollupAggRow = {
  customer_currency: SettlementCurrency;
  request_count: string;
  error_count: string;
  customer_cost_atoms: string;
  refunded_atoms: string;
  supplier_cost_usd_atoms: string;
  subsidy_atoms: string;
};

type CurrencySummaryEntry = {
  request_count: string;
  error_count: string;
  customer_revenue_atoms: string;
  refunded_atoms: string;
  net_revenue_atoms: string;
  net_revenue_reporting_atoms: string | null;
  supplier_cost_usd_atoms: string;
  subsidy_atoms: string;
};

export function registerAdminOverviewRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/dashboard/overview", requireAdmin, async (c) => {
    const query = parseQuery(c, dashboardQuerySchema);
    const defaults = defaultUtcDateRange(30);
    const from = query.from ?? defaults.from;
    const to = query.to ?? defaults.to;
    assertDateBounds(`${from}T00:00:00.000Z`, `${to}T00:00:00.000Z`, 366);
    const includeInternal = query.include_internal === "true";
    const { startIso, endExclusiveIso } = utcDateRangeToBounds(from, to);
    const rawLogStartIso = capRawLogStartIso(startIso, endExclusiveIso, 93);

    const [rollupRows, [rejectedRow], fx, [orgStats], [channelStats], [keyStats]] =
      await Promise.all([
        deps.db<CurrencyRollupAggRow[]>`
          SELECT
            r.customer_currency,
            coalesce(sum(r.request_count), 0)::text AS request_count,
            coalesce(sum(r.error_count), 0)::text AS error_count,
            coalesce(sum(r.customer_cost_atoms), 0)::text AS customer_cost_atoms,
            coalesce(sum(r.refunded_atoms), 0)::text AS refunded_atoms,
            coalesce(sum(r.supplier_cost_usd_atoms), 0)::text AS supplier_cost_usd_atoms,
            coalesce(sum(r.subsidy_atoms), 0)::text AS subsidy_atoms
          FROM public.usage_daily_rollups r
          LEFT JOIN public.organizations o ON o.id = r.organization_id
          WHERE r.day >= ${from}::date
            AND r.day <= ${to}::date
            AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
          GROUP BY r.customer_currency
        `,
        deps.db<{ gateway_rejected_count: string }[]>`
          SELECT count(*)::text AS gateway_rejected_count
          FROM public.inference_request_logs l
          LEFT JOIN public.organizations o ON o.id = l.organization_id
          WHERE l.http_status >= 400
            AND l.charge_id IS NULL
            AND l.started_at >= ${rawLogStartIso}::timestamptz
            AND l.started_at < ${endExclusiveIso}::timestamptz
            AND (${includeInternal}::boolean OR coalesce(o.is_internal, false) = false)
        `,
        loadReportingFxContext(deps.db),
        deps.db<
          {
            total_orgs: string;
            active_orgs: string;
            disabled_orgs: string;
            frozen_debt_orgs: string;
            personal_total: string;
            team_total: string;
            internal_total: string;
          }[]
        >`
          SELECT
            count(*) FILTER (WHERE ${includeInternal}::boolean OR o.is_internal = false)::text AS total_orgs,
            count(*) FILTER (WHERE (${includeInternal}::boolean OR o.is_internal = false) AND NOT o.disabled)::text AS active_orgs,
            count(*) FILTER (WHERE (${includeInternal}::boolean OR o.is_internal = false) AND o.disabled)::text AS disabled_orgs,
            count(*) FILTER (WHERE (${includeInternal}::boolean OR o.is_internal = false) AND w.frozen_debt)::text AS frozen_debt_orgs,
            count(*) FILTER (WHERE o.is_internal = false AND o.kind = 'PERSONAL')::text AS personal_total,
            count(*) FILTER (WHERE o.is_internal = false AND o.kind = 'TEAM')::text AS team_total,
            count(*) FILTER (WHERE o.is_internal = true)::text AS internal_total
          FROM public.organizations o
          JOIN public.wallets w ON w.organization_id = o.id
        `,
        deps.db<
          { total_channels: string; enabled_channels: string; auto_disabled_channels: string }[]
        >`
          SELECT
            count(*)::text AS total_channels,
            count(*) FILTER (WHERE enabled)::text AS enabled_channels,
            count(*) FILTER (WHERE auto_disabled_reason IS NOT NULL)::text AS auto_disabled_channels
          FROM public.channels
        `,
        deps.db<
          {
            total_keys: string;
            healthy_keys: string;
            cooling_down_keys: string;
            disabled_keys: string;
          }[]
        >`
          SELECT
            count(*)::text AS total_keys,
            count(*) FILTER (WHERE enabled AND (cooldown_until IS NULL OR cooldown_until <= now()))::text AS healthy_keys,
            count(*) FILTER (WHERE enabled AND cooldown_until IS NOT NULL AND cooldown_until > now())::text AS cooling_down_keys,
            count(*) FILTER (WHERE NOT enabled)::text AS disabled_keys
          FROM public.channel_keys
        `,
      ]);

    const byCurrency: Record<string, CurrencySummaryEntry> = {};
    for (const code of fx.currencyCodes) {
      byCurrency[code] = {
        request_count: "0",
        error_count: "0",
        customer_revenue_atoms: "0",
        refunded_atoms: "0",
        net_revenue_atoms: "0",
        net_revenue_reporting_atoms: "0",
        supplier_cost_usd_atoms: "0",
        subsidy_atoms: "0",
      };
    }

    let settledRequests = 0n;
    let chargeErrors = 0n;
    let totalSupplierUsd = 0n;
    let totalRevenueUsdAtoms = 0n;
    let totalSubsidyUsdAtoms = 0n;
    let comparableMarginUsdAtoms = 0n;
    let reportingNetRevenueAtoms = 0n;
    let reportingSupplierCostAtoms = 0n;
    let reportingGrossMarginAtoms = 0n;
    let reportingSubsidyAtoms = 0n;
    const unconvertedCurrencies = new Set<string>();

    for (const row of rollupRows) {
      settledRequests += BigInt(row.request_count);
      chargeErrors += BigInt(row.error_count);
      const gross = BigInt(row.customer_cost_atoms);
      const refunded = BigInt(row.refunded_atoms);
      const net = gross - refunded;
      const supplierUsd = BigInt(row.supplier_cost_usd_atoms);
      const subsidy = BigInt(row.subsidy_atoms);
      totalSupplierUsd += supplierUsd;

      const netInReporting = fx.convertToReporting(net, row.customer_currency);
      const supplierInReporting = fx.convertToReporting(supplierUsd, "USD");
      const subsidyInReporting = fx.convertToReporting(subsidy, row.customer_currency);

      byCurrency[row.customer_currency] = {
        request_count: row.request_count,
        error_count: row.error_count,
        customer_revenue_atoms: gross.toString(),
        refunded_atoms: refunded.toString(),
        net_revenue_atoms: net.toString(),
        net_revenue_reporting_atoms: netInReporting !== null ? netInReporting.toString() : null,
        supplier_cost_usd_atoms: supplierUsd.toString(),
        subsidy_atoms: subsidy.toString(),
      };

      const netInUsd = fx.convertToCurrency(net, row.customer_currency, "USD");
      if (netInUsd !== null) {
        totalRevenueUsdAtoms += netInUsd;
        comparableMarginUsdAtoms += netInUsd - supplierUsd;
      } else if (net === 0n) {
        comparableMarginUsdAtoms -= supplierUsd;
      }

      const subsidyInUsd = fx.convertToCurrency(subsidy, row.customer_currency, "USD");
      if (subsidyInUsd !== null) totalSubsidyUsdAtoms += subsidyInUsd;

      if (netInReporting !== null) {
        reportingNetRevenueAtoms += netInReporting;
      } else if (net !== 0n) {
        unconvertedCurrencies.add(row.customer_currency);
      }
      if (supplierInReporting !== null) {
        reportingSupplierCostAtoms += supplierInReporting;
      } else if (supplierUsd !== 0n) {
        unconvertedCurrencies.add("USD");
      }
      if (subsidyInReporting !== null) {
        reportingSubsidyAtoms += subsidyInReporting;
      } else if (subsidy !== 0n) {
        unconvertedCurrencies.add(row.customer_currency);
      }

      const marginComparable =
        (netInReporting !== null || net === 0n) &&
        (supplierInReporting !== null || supplierUsd === 0n);
      if (marginComparable) {
        reportingGrossMarginAtoms += (netInReporting ?? 0n) - (supplierInReporting ?? 0n);
      }
    }

    const gatewayRejectedCount = BigInt(rejectedRow?.gateway_rejected_count ?? "0");
    return c.json({
      from,
      to,
      reporting_base_currency: fx.reportingBaseCurrency,
      gateway_rejected_count: gatewayRejectedCount.toString(),
      request_summary: {
        settled_requests: settledRequests.toString(),
        charge_errors: chargeErrors.toString(),
        gateway_rejected: gatewayRejectedCount.toString(),
        total_errors: (chargeErrors + gatewayRejectedCount).toString(),
      },
      revenue_by_currency: byCurrency,
      reporting_summary: {
        currency: fx.reportingBaseCurrency,
        net_customer_revenue_atoms: reportingNetRevenueAtoms.toString(),
        supplier_cost_atoms: reportingSupplierCostAtoms.toString(),
        gross_margin_atoms: reportingGrossMarginAtoms.toString(),
        subsidy_atoms: reportingSubsidyAtoms.toString(),
        unconverted_currencies: [...unconvertedCurrencies].sort(),
      },
      usd_summary: {
        points_per_usd: fx.pointsPerUsd.toString(),
        net_customer_revenue_usd_atoms: totalRevenueUsdAtoms.toString(),
        supplier_cost_usd_atoms: totalSupplierUsd.toString(),
        gross_margin_usd_atoms: comparableMarginUsdAtoms.toString(),
        subsidy_usd_atoms: totalSubsidyUsdAtoms.toString(),
      },
      organizations: {
        total: Number(orgStats?.total_orgs ?? "0"),
        active: Number(orgStats?.active_orgs ?? "0"),
        disabled: Number(orgStats?.disabled_orgs ?? "0"),
        frozen_debt: Number(orgStats?.frozen_debt_orgs ?? "0"),
        personal_total: Number(orgStats?.personal_total ?? "0"),
        team_total: Number(orgStats?.team_total ?? "0"),
        internal_total: Number(orgStats?.internal_total ?? "0"),
      },
      channel_health: {
        channels_total: Number(channelStats?.total_channels ?? "0"),
        channels_enabled: Number(channelStats?.enabled_channels ?? "0"),
        channels_auto_disabled: Number(channelStats?.auto_disabled_channels ?? "0"),
        keys_total: Number(keyStats?.total_keys ?? "0"),
        keys_healthy: Number(keyStats?.healthy_keys ?? "0"),
        keys_cooling_down: Number(keyStats?.cooling_down_keys ?? "0"),
        keys_disabled: Number(keyStats?.disabled_keys ?? "0"),
      },
    });
  });
}
