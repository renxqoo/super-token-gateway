import {
  NIL_UUID,
  fastUuidV7,
  loadCurrencyDecimalsMap,
  type UsageMonitorRuleCode,
  type UsageMonitorSeverity,
} from "@gateway/db";
import {
  convertAtomsByActiveFx,
  isCurrencyCode,
  type ActiveFxRateEntry,
  type CurrencyDecimalsMap,
} from "@gateway/kernel";
import type { SQL } from "bun";

export type UsageMonitorJobOptions = {
  readonly nowMs?: number | undefined;
  readonly lookbackMinutes?: number | undefined;
  readonly errorBurstThreshold?: number | undefined;
  readonly spendSpikeMultiplier?: number | undefined;
  readonly spendSpikeMinAtoms?: bigint | undefined;
  readonly highRejectRateBps?: number | undefined;
  readonly highRejectMinRequests?: number | undefined;
  readonly ipBlockBurstThreshold?: number | undefined;
};

export type UsageMonitorJobSummary = {
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly windowsEvaluated?: number | undefined;
  readonly findingsCreated: number;
  readonly errorBurstFindings: number;
  readonly spendSpikeFindings: number;
  readonly highRejectRateFindings: number;
  readonly ipBlockBurstFindings: number;
};

type SettingRow = {
  key: string;
  value: unknown;
};

type WindowStatsRow = {
  organization_id: string;
  api_key_id: string | null;
  settlement_currency: string;
  total_count: string;
  burst_error_count: string;
  reject_error_count: string;
  ip_block_count?: string | undefined;
  minute_spend_atoms: string;
  baseline_24h_atoms: string;
};

type ActiveFxPairRow = ActiveFxRateEntry;

type UsageMonitorResolvedConfig = {
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly activeFxRows: readonly ActiveFxPairRow[];
  readonly defaultSettlementCurrency: string;
  readonly pointsPerUsd: bigint;
  readonly errorBurstThreshold: number;
  readonly spendSpikeMultiplier: number;
  readonly spendSpikeMinAtoms: bigint;
  readonly highRejectRateBps: number;
  readonly highRejectMinRequests: number;
  readonly ipBlockBurstThreshold: number;
};

function parseSettingScalar(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

function readNumSetting(raw: unknown, fallback: number, min: number): number {
  const val = parseSettingScalar(raw);
  const parsed = typeof val === "number" ? val : typeof val === "string" ? Number(val.trim()) : NaN;
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

function readBigIntSetting(raw: unknown, fallback: bigint, min: bigint): bigint {
  const val = parseSettingScalar(raw);
  if (typeof val === "bigint") return val >= min ? val : fallback;
  if (typeof val === "number" && Number.isInteger(val)) {
    const b = BigInt(val);
    return b >= min ? b : fallback;
  }
  if (typeof val === "string" && /^\d+$/.test(val.trim())) {
    const b = BigInt(val.trim());
    return b >= min ? b : fallback;
  }
  return fallback;
}

async function recordFindingIfNew(
  db: SQL,
  input: {
    readonly organizationId: string;
    readonly apiKeyId: string | null;
    readonly ruleCode: UsageMonitorRuleCode;
    readonly severity: UsageMonitorSeverity;
    readonly windowStartIso: string;
    readonly windowEndIso: string;
    readonly metrics: Record<string, unknown>;
  },
): Promise<boolean> {
  const id = fastUuidV7();
  const inserted = await db<{ id: string }[]>`
    INSERT INTO public.usage_monitor_findings (
      id, organization_id, api_key_id, rule_code, severity, status,
      window_start, window_end, metrics
    )
    VALUES (
      ${id}::uuid,
      ${input.organizationId}::uuid,
      ${input.apiKeyId}::uuid,
      ${input.ruleCode},
      ${input.severity},
      'OPEN',
      ${input.windowStartIso}::timestamptz,
      ${input.windowEndIso}::timestamptz,
      ${db.json(input.metrics)}
    )
    ON CONFLICT DO NOTHING
    RETURNING id
  `;
  return inserted.length > 0;
}

async function loadUsageMonitorConfig(
  db: SQL,
  options?: UsageMonitorJobOptions,
): Promise<UsageMonitorResolvedConfig> {
  const [settingRows, currencyDecimals, activeFxRows] = await Promise.all([
    db<SettingRow[]>`
      SELECT key, value
      FROM public.platform_settings
      WHERE key IN (
        'default_settlement_currency',
        'points_per_usd',
        'usage_monitor_error_burst_threshold',
        'usage_monitor_spend_spike_multiplier',
        'usage_monitor_spend_spike_min_atoms',
        'usage_monitor_high_reject_rate_bps',
        'usage_monitor_high_reject_min_requests',
        'usage_monitor_ip_block_burst_threshold'
      )
    `,
    loadCurrencyDecimalsMap(db),
    db<ActiveFxPairRow[]>`
      SELECT
        base_currency,
        quote_currency,
        rate_numerator::text,
        rate_denominator::text
      FROM public.fx_rate_versions
      WHERE cancelled_at IS NULL
        AND effective_from <= now()
        AND (effective_to IS NULL OR effective_to > now())
      ORDER BY effective_from DESC, id ASC
    `,
  ]);
  const settingsMap = new Map(settingRows.map((row) => [row.key, row.value]));

  const rawDefaultCur = parseSettingScalar(settingsMap.get("default_settlement_currency"));
  const candidateCur =
    typeof rawDefaultCur === "string" ? rawDefaultCur.trim().toUpperCase() : "USD";
  const defaultSettlementCurrency =
    isCurrencyCode(candidateCur) && Object.hasOwn(currencyDecimals, candidateCur)
      ? candidateCur
      : "USD";
  const pointsPerUsd = readBigIntSetting(settingsMap.get("points_per_usd"), 1_000n, 1n);

  const errorBurstThreshold = Math.trunc(
    options?.errorBurstThreshold ??
      readNumSetting(settingsMap.get("usage_monitor_error_burst_threshold"), 20, 1),
  );
  const spendSpikeMultiplier =
    options?.spendSpikeMultiplier ??
    readNumSetting(settingsMap.get("usage_monitor_spend_spike_multiplier"), 5, 1);
  const spendSpikeMinAtoms =
    options?.spendSpikeMinAtoms ??
    readBigIntSetting(settingsMap.get("usage_monitor_spend_spike_min_atoms"), 1_000_000n, 1n);
  const highRejectRateBps = Math.trunc(
    options?.highRejectRateBps ??
      readNumSetting(settingsMap.get("usage_monitor_high_reject_rate_bps"), 5_000, 100),
  );
  const highRejectMinRequests = Math.trunc(
    options?.highRejectMinRequests ??
      readNumSetting(settingsMap.get("usage_monitor_high_reject_min_requests"), 20, 1),
  );
  const ipBlockBurstThreshold = Math.trunc(
    options?.ipBlockBurstThreshold ??
      readNumSetting(settingsMap.get("usage_monitor_ip_block_burst_threshold"), 10, 1),
  );

  return {
    currencyDecimals,
    activeFxRows,
    defaultSettlementCurrency,
    pointsPerUsd,
    errorBurstThreshold,
    spendSpikeMultiplier,
    spendSpikeMinAtoms,
    highRejectRateBps,
    highRejectMinRequests,
    ipBlockBurstThreshold,
  };
}

export async function runUsageMonitorEvaluation(
  db: SQL,
  options?: UsageMonitorJobOptions,
): Promise<UsageMonitorJobSummary> {
  const lookbackMinutes = Math.max(1, Math.min(1_440, Math.trunc(options?.lookbackMinutes ?? 1)));
  if (lookbackMinutes > 1) {
    const endNowMs = Math.trunc(options?.nowMs ?? Date.now());
    const lastWindowStartMs = Math.floor(endNowMs / 60_000) * 60_000;
    const rangeStartMs = lastWindowStartMs - (lookbackMinutes - 1) * 60_000;
    const rangeEndMs = lastWindowStartMs + 60_000;
    const rangeStartIso = new Date(rangeStartMs).toISOString();
    const rangeEndIso = new Date(rangeEndMs).toISOString();
    const activeRows = await db<{ minute_ms: string }[]>`
      SELECT DISTINCT (floor(extract(epoch FROM ts) / 60) * 60000)::bigint::text AS minute_ms
      FROM (
        SELECT started_at AS ts
        FROM public.inference_request_logs
        WHERE organization_id IS NOT NULL
          AND started_at >= ${rangeStartIso}::timestamptz
          AND started_at < ${rangeEndIso}::timestamptz
        UNION ALL
        SELECT created_at AS ts
        FROM public.usage_charges
        WHERE created_at >= ${rangeStartIso}::timestamptz
          AND created_at < ${rangeEndIso}::timestamptz
      ) active
      ORDER BY 1 ASC
    `;
    let findingsCreated = 0;
    let errorBurstFindings = 0;
    let spendSpikeFindings = 0;
    let highRejectRateFindings = 0;
    let ipBlockBurstFindings = 0;
    if (activeRows.length > 0) {
      const config = await loadUsageMonitorConfig(db, options);
      for (const row of activeRows) {
        const minuteMs = Number(row.minute_ms);
        if (!Number.isFinite(minuteMs)) continue;
        const single = await runSingleWindowUsageMonitorEvaluation(db, config, minuteMs);
        findingsCreated += single.findingsCreated;
        errorBurstFindings += single.errorBurstFindings;
        spendSpikeFindings += single.spendSpikeFindings;
        highRejectRateFindings += single.highRejectRateFindings;
        ipBlockBurstFindings += single.ipBlockBurstFindings;
      }
    }
    return {
      windowStart: rangeStartIso,
      windowEnd: rangeEndIso,
      windowsEvaluated: activeRows.length,
      findingsCreated,
      errorBurstFindings,
      spendSpikeFindings,
      highRejectRateFindings,
      ipBlockBurstFindings,
    };
  }
  const config = await loadUsageMonitorConfig(db, options);
  return runSingleWindowUsageMonitorEvaluation(db, config, options?.nowMs);
}

async function runSingleWindowUsageMonitorEvaluation(
  db: SQL,
  config: UsageMonitorResolvedConfig,
  rawNowMs?: number,
): Promise<UsageMonitorJobSummary> {
  const nowMs = Math.trunc(rawNowMs ?? Date.now());
  const windowStartMs = Math.floor(nowMs / 60_000) * 60_000;
  const windowEndMs = windowStartMs + 60_000;
  const baselineStartMs = windowStartMs - 86_400_000;

  const windowStartIso = new Date(windowStartMs).toISOString();
  const windowEndIso = new Date(windowEndMs).toISOString();
  const todayDay = windowStartIso.slice(0, 10);
  const yesterdayDay = new Date(baselineStartMs).toISOString().slice(0, 10);
  const todayStartMs = Date.parse(`${todayDay}T00:00:00.000Z`);
  const yesterdayWeightMs = Math.max(
    0,
    Math.min(86_400_000, 86_400_000 - (windowStartMs - todayStartMs)),
  );

  const {
    currencyDecimals,
    activeFxRows,
    defaultSettlementCurrency,
    pointsPerUsd,
    errorBurstThreshold,
    spendSpikeMultiplier,
    spendSpikeMinAtoms,
    highRejectRateBps,
    highRejectMinRequests,
    ipBlockBurstThreshold,
  } = config;

  const windowRows = await db.begin("isolation level read committed read only", async (tx) => {
    await tx`SET LOCAL enable_nestloop = off`;
    await tx`SET LOCAL enable_sort = off`;
    return tx<WindowStatsRow[]>`
      WITH req_logs AS MATERIALIZED (
        SELECT
          l.request_id,
          l.organization_id,
          l.api_key_id,
          (l.http_status >= 500 OR l.http_status = 402) AS is_burst_err,
          (l.http_status >= 400) AS is_reject_err,
          (l.http_status = 403 AND l.error_code = 'ip_not_allowed') AS is_ip_block
        FROM public.inference_request_logs l
        WHERE l.organization_id IS NOT NULL
          AND l.started_at >= ${windowStartIso}::timestamptz
          AND l.started_at < ${windowEndIso}::timestamptz
      ),
      log_agg AS (
        SELECT
          organization_id,
          api_key_id,
          count(*)::bigint AS total_count,
          count(*) FILTER (WHERE is_burst_err)::bigint AS burst_error_count,
          count(*) FILTER (WHERE is_reject_err)::bigint AS reject_error_count,
          count(*) FILTER (WHERE is_ip_block)::bigint AS ip_block_count
        FROM req_logs
        GROUP BY organization_id, api_key_id
      ),
      log_ids AS (
        SELECT DISTINCT request_id
        FROM req_logs
      ),
      charge_agg AS (
        SELECT
          uc.organization_id,
          uc.api_key_id,
          count(*) FILTER (WHERE li.request_id IS NULL)::bigint AS total_count,
          count(*) FILTER (
            WHERE li.request_id IS NULL
              AND (uc.status = 'ERROR' OR uc.error_code IS NOT NULL)
          )::bigint AS err_count,
          coalesce(sum(uc.customer_cost_atoms), 0)::bigint AS minute_spend_atoms
        FROM public.usage_charges uc
        LEFT JOIN log_ids li ON li.request_id = uc.request_id
        WHERE uc.created_at >= ${windowStartIso}::timestamptz
          AND uc.created_at < ${windowEndIso}::timestamptz
        GROUP BY uc.organization_id, uc.api_key_id
      ),
      merged AS MATERIALIZED (
        SELECT
          coalesce(ca.organization_id, la.organization_id) AS organization_id,
          coalesce(ca.api_key_id, la.api_key_id) AS api_key_id,
          (coalesce(la.total_count, 0) + coalesce(ca.total_count, 0))::bigint AS total_count,
          (coalesce(la.burst_error_count, 0) + coalesce(ca.err_count, 0))::bigint AS burst_error_count,
          (coalesce(la.reject_error_count, 0) + coalesce(ca.err_count, 0))::bigint AS reject_error_count,
          coalesce(la.ip_block_count, 0)::bigint AS ip_block_count,
          coalesce(ca.minute_spend_atoms, 0)::bigint AS minute_spend_atoms
        FROM charge_agg ca
        FULL OUTER JOIN log_agg la
          ON la.organization_id = ca.organization_id
         AND la.api_key_id IS NOT DISTINCT FROM ca.api_key_id
      ),
      base AS (
        SELECT
          r.organization_id,
          NULLIF(r.api_key_id, ${NIL_UUID}::uuid) AS api_key_id,
          floor(
            coalesce(sum(r.customer_cost_atoms) FILTER (WHERE r.day = ${yesterdayDay}::date), 0)
            * ${yesterdayWeightMs.toString()}::numeric
            / 86400000
          )::bigint AS yesterday_weighted_atoms,
          coalesce(sum(r.customer_cost_atoms) FILTER (WHERE r.day = ${todayDay}::date), 0)::bigint AS today_atoms
        FROM public.usage_daily_rollups r
        JOIN (SELECT DISTINCT organization_id FROM merged WHERE minute_spend_atoms > 0) c
          ON c.organization_id = r.organization_id
        WHERE r.day IN (${yesterdayDay}::date, ${todayDay}::date)
        GROUP BY r.organization_id, r.api_key_id
      )
      SELECT
        m.organization_id,
        m.api_key_id,
        coalesce(o.settlement_currency, ${defaultSettlementCurrency}) AS settlement_currency,
        m.total_count::text,
        m.burst_error_count::text,
        m.reject_error_count::text,
        m.ip_block_count::text,
        m.minute_spend_atoms::text,
        (
          coalesce(b.yesterday_weighted_atoms, 0)
          + CASE
              WHEN coalesce(b.today_atoms, 0) >= m.minute_spend_atoms
                THEN coalesce(b.today_atoms, 0) - m.minute_spend_atoms
              ELSE coalesce(b.today_atoms, 0)
            END
        )::text AS baseline_24h_atoms
      FROM merged m
      LEFT JOIN public.organizations o ON o.id = m.organization_id
      LEFT JOIN base b
        ON b.organization_id = m.organization_id
       AND b.api_key_id IS NOT DISTINCT FROM m.api_key_id
    `;
  });

  let errorBurstFindings = 0;
  let highRejectRateFindings = 0;
  let spendSpikeFindings = 0;
  let ipBlockBurstFindings = 0;
  const multScaled = BigInt(Math.round(spendSpikeMultiplier * 1_000));

  for (const row of windowRows) {
    const totalCount = Number(row.total_count);
    const burstCount = Number(row.burst_error_count);
    const rejectCount = Number(row.reject_error_count);
    const ipBlockCount = Number(row.ip_block_count ?? "0");

    if (burstCount >= errorBurstThreshold) {
      const severity: UsageMonitorSeverity =
        burstCount >= errorBurstThreshold * 2 ? "CRITICAL" : "WARN";
      const created = await recordFindingIfNew(db, {
        organizationId: row.organization_id,
        apiKeyId: row.api_key_id,
        ruleCode: "ERROR_BURST",
        severity,
        windowStartIso,
        windowEndIso,
        metrics: {
          error_count: burstCount,
          total_count: totalCount,
          threshold: errorBurstThreshold,
        },
      });
      if (created) errorBurstFindings += 1;
    }

    if (totalCount >= highRejectMinRequests) {
      const rejectRateBps = Math.floor((rejectCount * 10_000) / totalCount);
      if (rejectRateBps >= highRejectRateBps) {
        const severity: UsageMonitorSeverity = rejectRateBps >= 8_000 ? "CRITICAL" : "WARN";
        const created = await recordFindingIfNew(db, {
          organizationId: row.organization_id,
          apiKeyId: row.api_key_id,
          ruleCode: "HIGH_REJECT_RATE",
          severity,
          windowStartIso,
          windowEndIso,
          metrics: {
            reject_count: rejectCount,
            total_count: totalCount,
            reject_rate_bps: rejectRateBps,
            threshold_bps: highRejectRateBps,
          },
        });
        if (created) highRejectRateFindings += 1;
      }
    }

    const minuteSpend = BigInt(row.minute_spend_atoms);
    const baseline24h = BigInt(row.baseline_24h_atoms);
    const orgCurrency = row.settlement_currency || defaultSettlementCurrency;
    if (minuteSpend > 0n) {
      const effectiveMinAtoms = convertAtomsByActiveFx({
        atoms: spendSpikeMinAtoms,
        fromCurrency: defaultSettlementCurrency,
        toCurrency: orgCurrency,
        fxRows: activeFxRows,
        decimalsMap: currencyDecimals,
        rounding: "ceil",
        pointsPerUsdFallback: pointsPerUsd,
      });
      if (effectiveMinAtoms === null) {
        console.warn(
          JSON.stringify({
            service: "usage_monitor",
            event: "spend_spike_threshold_fx_missing",
            organization_id: row.organization_id,
            from_currency: defaultSettlementCurrency,
            to_currency: orgCurrency,
          }),
        );
      } else {
        const coldStartThreshold =
          effectiveMinAtoms * BigInt(Math.max(1, Math.ceil(spendSpikeMultiplier)));
        const isColdStartSpike = baseline24h === 0n && minuteSpend >= coldStartThreshold;
        const isBaselineSpike =
          baseline24h > 0n &&
          minuteSpend >= effectiveMinAtoms &&
          minuteSpend * 1_440_000n > baseline24h * multScaled;
        if (isColdStartSpike || isBaselineSpike) {
          const avgPerMin = baseline24h / 1_440n;
          const ratio =
            baseline24h > 0n
              ? Math.round((Number(minuteSpend) / (Number(baseline24h) / 1440)) * 100) / 100
              : Math.round((Number(minuteSpend) / Math.max(1, Number(effectiveMinAtoms))) * 100) /
                100;
          const severity: UsageMonitorSeverity = isColdStartSpike
            ? minuteSpend >= coldStartThreshold * 2n
              ? "CRITICAL"
              : "WARN"
            : minuteSpend * 1_440_000n >= baseline24h * multScaled * 2n
              ? "CRITICAL"
              : "WARN";
          const created = await recordFindingIfNew(db, {
            organizationId: row.organization_id,
            apiKeyId: row.api_key_id,
            ruleCode: "SPEND_SPIKE",
            severity,
            windowStartIso,
            windowEndIso,
            metrics: {
              currency: orgCurrency,
              minute_spend_atoms: minuteSpend.toString(),
              baseline_24h_atoms: baseline24h.toString(),
              baseline_avg_per_minute_atoms: avgPerMin.toString(),
              multiplier_observed: ratio,
              multiplier_threshold: spendSpikeMultiplier,
              min_spend_threshold_atoms: spendSpikeMinAtoms.toString(),
              min_spend_threshold_currency: defaultSettlementCurrency,
              effective_min_spend_threshold_atoms: effectiveMinAtoms.toString(),
              threshold_fx_applied: orgCurrency !== defaultSettlementCurrency,
              ...(isColdStartSpike ? { cold_start: true } : {}),
            },
          });
          if (created) spendSpikeFindings += 1;
        }
      }
    }

    if (ipBlockCount >= ipBlockBurstThreshold) {
      const severity: UsageMonitorSeverity =
        ipBlockCount >= ipBlockBurstThreshold * 2 ? "CRITICAL" : "WARN";
      const created = await recordFindingIfNew(db, {
        organizationId: row.organization_id,
        apiKeyId: row.api_key_id,
        ruleCode: "IP_BLOCK_BURST",
        severity,
        windowStartIso,
        windowEndIso,
        metrics: {
          ip_block_count: ipBlockCount,
          total_count: totalCount,
          threshold: ipBlockBurstThreshold,
        },
      });
      if (created) ipBlockBurstFindings += 1;
    }
  }

  return {
    windowStart: windowStartIso,
    windowEnd: windowEndIso,
    findingsCreated:
      errorBurstFindings + spendSpikeFindings + highRejectRateFindings + ipBlockBurstFindings,
    errorBurstFindings,
    spendSpikeFindings,
    highRejectRateFindings,
    ipBlockBurstFindings,
  };
}
