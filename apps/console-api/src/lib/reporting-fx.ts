import { loadCurrencyDecimalsMap } from "@gateway/db";
import type { CurrencyDecimalsMap, SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { parsePlatformSettingValue, parsePositiveBigInt } from "../http.ts";
import { convertSignedAtomsByActiveFx, type ActiveFxRow } from "../pricing-compiler.ts";

export type ReportingFxContext = {
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly currencyCodes: readonly string[];
  readonly activeFxRows: readonly ActiveFxRow[];
  readonly pointsPerUsd: bigint;
  readonly reportingBaseCurrency: string;
  convertToReporting(atoms: bigint, fromCurrency: string): bigint | null;
  convertToCurrency(atoms: bigint, fromCurrency: string, toCurrency: string): bigint | null;
};

export type ReportingGroupBy = "day" | "model" | "channel" | "org" | "currency";

export type ReportingRollupRow = {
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

type MetricsAcc = {
  request_count: bigint;
  error_count: bigint;
  input_tokens: bigint;
  output_tokens: bigint;
  cache_read_tokens: bigint;
  reasoning_tokens: bigint;
  supplier_cost_usd_atoms: bigint;
  net_revenue_reporting_atoms: bigint;
  supplier_cost_reporting_atoms: bigint;
  gross_margin_reporting_atoms: bigint;
  subsidy_reporting_atoms: bigint;
  unconverted_currencies: Set<string>;
};

type DayBucket = MetricsAcc & {
  day: string;
  gateway_rejected_count: bigint;
  revenue_by_currency: Record<string, bigint>;
};

type BreakdownAcc = MetricsAcc & {
  key: string;
  label: string;
  secondary_label: string | null;
  currencies: Set<string>;
  customer_cost_atoms: bigint;
  refunded_atoms: bigint;
  subsidy_atoms: bigint;
};

function createMetricsAcc(): MetricsAcc {
  return {
    request_count: 0n,
    error_count: 0n,
    input_tokens: 0n,
    output_tokens: 0n,
    cache_read_tokens: 0n,
    reasoning_tokens: 0n,
    supplier_cost_usd_atoms: 0n,
    net_revenue_reporting_atoms: 0n,
    supplier_cost_reporting_atoms: 0n,
    gross_margin_reporting_atoms: 0n,
    subsidy_reporting_atoms: 0n,
    unconverted_currencies: new Set<string>(),
  };
}

function groupIdentity(row: ReportingRollupRow, groupBy: ReportingGroupBy) {
  if (groupBy === "day") return { key: row.day, label: row.day, secondary_label: null };
  if (groupBy === "model") {
    return {
      key: row.model_id,
      label: row.model_public_id ?? row.model_id,
      secondary_label: row.model_display_name,
    };
  }
  if (groupBy === "channel") {
    return {
      key: row.channel_id,
      label: row.channel_name ?? row.channel_id,
      secondary_label: null,
    };
  }
  if (groupBy === "org") {
    return {
      key: row.organization_id,
      label: row.organization_name ?? row.organization_id,
      secondary_label: row.organization_slug,
    };
  }
  return { key: row.customer_currency, label: row.customer_currency, secondary_label: null };
}

export async function loadReportingFxContext(db: SQL): Promise<ReportingFxContext> {
  const [currencyDecimals, activeFxRows, settingRows] = await Promise.all([
    loadCurrencyDecimalsMap(db),
    db<ActiveFxRow[]>`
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
    db<{ key: string; value: unknown }[]>`
      SELECT key, value
      FROM public.platform_settings
      WHERE key IN ('points_per_usd', 'reporting_base_currency')
    `,
  ]);

  const settingsMap = new Map(
    settingRows.map((row) => [row.key, parsePlatformSettingValue(row.value)]),
  );
  const pointsPerUsd = parsePositiveBigInt(settingsMap.get("points_per_usd"), 1000n);
  const rawBase = settingsMap.get("reporting_base_currency");
  const normalizedBase = typeof rawBase === "string" ? rawBase.trim().toUpperCase() : "";
  const reportingBaseCurrency =
    normalizedBase.length > 0 && Object.hasOwn(currencyDecimals, normalizedBase)
      ? normalizedBase
      : "USD";

  const convertToCurrency = (
    atoms: bigint,
    fromCurrency: string,
    toCurrency: string,
  ): bigint | null =>
    convertSignedAtomsByActiveFx({
      atoms,
      fromCurrency,
      toCurrency,
      activeFxRows,
      currencyDecimals,
      pointsPerUsdFallback: pointsPerUsd,
    });

  return {
    currencyDecimals,
    currencyCodes: Object.keys(currencyDecimals).sort(),
    activeFxRows,
    pointsPerUsd,
    reportingBaseCurrency,
    convertToReporting: (atoms, fromCurrency) =>
      convertToCurrency(atoms, fromCurrency, reportingBaseCurrency),
    convertToCurrency,
  };
}

export function capRawLogStartIso(startIso: string, endExclusiveIso: string, maxDays = 93): string {
  const startMs = Date.parse(startIso);
  const endExclusiveMs = Date.parse(endExclusiveIso);
  const maxSpanMs = maxDays * 86_400_000;
  if (!Number.isFinite(startMs) || !Number.isFinite(endExclusiveMs)) return startIso;
  return endExclusiveMs - startMs > maxSpanMs
    ? new Date(endExclusiveMs - maxSpanMs).toISOString()
    : startIso;
}

export function aggregateReportingTimeseries(input: {
  readonly rollupRows: readonly ReportingRollupRow[];
  readonly rejectedDayRows: readonly { day: string; gateway_rejected_count: string }[];
  readonly groupBy: ReportingGroupBy;
  readonly fx: ReportingFxContext;
}) {
  const { rollupRows, rejectedDayRows, groupBy, fx } = input;
  const dayBuckets = new Map<string, DayBucket>();
  const groupMap = new Map<string, BreakdownAcc>();
  const totals = createMetricsAcc();
  let totalGatewayRejected = 0n;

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

    const netRaw = fx.convertToReporting(net, row.customer_currency);
    const supRaw = fx.convertToReporting(supplierUsd, "USD");
    const subRaw = fx.convertToReporting(subsidy, row.customer_currency);
    const unconverted: string[] = [];
    if (netRaw === null && net !== 0n) unconverted.push(row.customer_currency);
    if (supRaw === null && supplierUsd !== 0n) unconverted.push("USD");
    if (subRaw === null && subsidy !== 0n) unconverted.push(row.customer_currency);
    const netRep = netRaw ?? 0n;
    const supRep = supRaw ?? 0n;
    const subRep = subRaw ?? 0n;
    const marginRep =
      (netRaw !== null || net === 0n) && (supRaw !== null || supplierUsd === 0n)
        ? netRep - supRep
        : 0n;

    const addTo = (acc: MetricsAcc) => {
      acc.request_count += reqCount;
      acc.error_count += errCount;
      acc.input_tokens += inTok;
      acc.output_tokens += outTok;
      acc.cache_read_tokens += cacheTok;
      acc.reasoning_tokens += reasonTok;
      acc.supplier_cost_usd_atoms += supplierUsd;
      acc.net_revenue_reporting_atoms += netRep;
      acc.supplier_cost_reporting_atoms += supRep;
      acc.gross_margin_reporting_atoms += marginRep;
      acc.subsidy_reporting_atoms += subRep;
      for (const cur of unconverted) acc.unconverted_currencies.add(cur);
    };

    addTo(totals);

    let d = dayBuckets.get(row.day);
    if (!d) {
      d = {
        ...createMetricsAcc(),
        day: row.day,
        gateway_rejected_count: 0n,
        revenue_by_currency: {},
      };
      dayBuckets.set(row.day, d);
    }
    addTo(d);
    d.revenue_by_currency[row.customer_currency] =
      (d.revenue_by_currency[row.customer_currency] ?? 0n) + net;

    const ident = groupIdentity(row, groupBy);
    let acc = groupMap.get(ident.key);
    if (!acc) {
      acc = {
        ...createMetricsAcc(),
        ...ident,
        currencies: new Set<string>(),
        customer_cost_atoms: 0n,
        refunded_atoms: 0n,
        subsidy_atoms: 0n,
      };
      groupMap.set(ident.key, acc);
    }
    acc.currencies.add(row.customer_currency);
    acc.customer_cost_atoms += gross;
    acc.refunded_atoms += refunded;
    acc.subsidy_atoms += subsidy;
    addTo(acc);
  }

  for (const rej of rejectedDayRows) {
    const count = BigInt(rej.gateway_rejected_count);
    totalGatewayRejected += count;
    let d = dayBuckets.get(rej.day);
    if (!d) {
      d = {
        ...createMetricsAcc(),
        day: rej.day,
        gateway_rejected_count: 0n,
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
      gross_margin_reporting_atoms: d.gross_margin_reporting_atoms.toString(),
      subsidy_reporting_atoms: d.subsidy_reporting_atoms.toString(),
      unconverted_currencies: [...d.unconverted_currencies].sort(),
      revenue_by_currency: Object.fromEntries(
        Object.entries(d.revenue_by_currency).map(([cur, val]) => [cur, val.toString()]),
      ),
    }));

  const breakdown = [...groupMap.values()]
    .sort((a, b) =>
      groupBy === "day"
        ? a.key.localeCompare(b.key)
        : a.net_revenue_reporting_atoms > b.net_revenue_reporting_atoms
          ? -1
          : a.net_revenue_reporting_atoms < b.net_revenue_reporting_atoms
            ? 1
            : a.label.localeCompare(b.label),
    )
    .map((g) => {
      const single = g.currencies.size === 1 ? [...g.currencies][0]! : null;
      return {
        key: g.key,
        label: g.label,
        secondary_label: g.secondary_label,
        currency: single,
        request_count: g.request_count.toString(),
        error_count: g.error_count.toString(),
        input_tokens: g.input_tokens.toString(),
        output_tokens: g.output_tokens.toString(),
        cache_read_tokens: g.cache_read_tokens.toString(),
        reasoning_tokens: g.reasoning_tokens.toString(),
        customer_cost_atoms: single !== null ? g.customer_cost_atoms.toString() : null,
        refunded_atoms: single !== null ? g.refunded_atoms.toString() : null,
        net_revenue_atoms:
          single !== null ? (g.customer_cost_atoms - g.refunded_atoms).toString() : null,
        supplier_cost_usd_atoms: g.supplier_cost_usd_atoms.toString(),
        subsidy_atoms: single !== null ? g.subsidy_atoms.toString() : null,
        net_revenue_reporting_atoms: g.net_revenue_reporting_atoms.toString(),
        supplier_cost_reporting_atoms: g.supplier_cost_reporting_atoms.toString(),
        gross_margin_reporting_atoms: g.gross_margin_reporting_atoms.toString(),
        subsidy_reporting_atoms: g.subsidy_reporting_atoms.toString(),
        unconverted_currencies: [...g.unconverted_currencies].sort(),
      };
    });

  const sortedUnconverted = [...totals.unconverted_currencies].sort();
  return {
    unconverted_currencies: sortedUnconverted,
    timeseries,
    breakdown,
    totals: {
      request_count: totals.request_count.toString(),
      error_count: totals.error_count.toString(),
      gateway_rejected_count: totalGatewayRejected.toString(),
      total_error_count: (totals.error_count + totalGatewayRejected).toString(),
      input_tokens: totals.input_tokens.toString(),
      output_tokens: totals.output_tokens.toString(),
      supplier_cost_usd_atoms: totals.supplier_cost_usd_atoms.toString(),
      net_revenue_reporting_atoms: totals.net_revenue_reporting_atoms.toString(),
      supplier_cost_reporting_atoms: totals.supplier_cost_reporting_atoms.toString(),
      gross_margin_reporting_atoms: totals.gross_margin_reporting_atoms.toString(),
      subsidy_reporting_atoms: totals.subsidy_reporting_atoms.toString(),
      unconverted_currencies: sortedUnconverted,
    },
  };
}
