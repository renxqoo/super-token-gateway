import {
  NIL_UUID,
  fastUuidV7,
  type UsageMonitorRuleCode,
  type UsageMonitorSeverity,
} from "@gateway/db";
import type { SQL } from "bun";

export type UsageMonitorJobOptions = {
  readonly nowMs?: number | undefined;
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
  total_count: string;
  burst_error_count: string;
  reject_error_count: string;
  ip_block_count?: string | undefined;
  minute_spend_atoms: string;
  baseline_24h_atoms: string;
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

export async function runUsageMonitorEvaluation(
  db: SQL,
  options?: UsageMonitorJobOptions,
): Promise<UsageMonitorJobSummary> {
  const nowMs = Math.trunc(options?.nowMs ?? Date.now());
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

  const settingRows = await db<SettingRow[]>`
    SELECT key, value
    FROM public.platform_settings
    WHERE key IN (
      'usage_monitor_error_burst_threshold',
      'usage_monitor_spend_spike_multiplier',
      'usage_monitor_spend_spike_min_atoms',
      'usage_monitor_high_reject_rate_bps',
      'usage_monitor_high_reject_min_requests',
      'usage_monitor_ip_block_burst_threshold'
    )
  `;
  const settingsMap = new Map(settingRows.map((row) => [row.key, row.value]));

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
    if (
      minuteSpend > 0n &&
      baseline24h > 0n &&
      minuteSpend >= spendSpikeMinAtoms &&
      minuteSpend * 1_440_000n > baseline24h * multScaled
    ) {
      const avgPerMin = baseline24h / 1_440n;
      const ratio =
        baseline24h > 0n
          ? Math.round((Number(minuteSpend) / (Number(baseline24h) / 1440)) * 100) / 100
          : spendSpikeMultiplier;
      const severity: UsageMonitorSeverity =
        minuteSpend * 1_440_000n >= baseline24h * multScaled * 2n ? "CRITICAL" : "WARN";
      const created = await recordFindingIfNew(db, {
        organizationId: row.organization_id,
        apiKeyId: row.api_key_id,
        ruleCode: "SPEND_SPIKE",
        severity,
        windowStartIso,
        windowEndIso,
        metrics: {
          minute_spend_atoms: minuteSpend.toString(),
          baseline_24h_atoms: baseline24h.toString(),
          baseline_avg_per_minute_atoms: avgPerMin.toString(),
          multiplier_observed: ratio,
          multiplier_threshold: spendSpikeMultiplier,
          min_spend_threshold_atoms: spendSpikeMinAtoms.toString(),
        },
      });
      if (created) spendSpikeFindings += 1;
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
