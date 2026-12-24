import type { ChannelHealthEventView, ChannelRuntimeOverrideView } from "@gateway/contracts";
import type { UpstreamBalanceSnapshot } from "@gateway/providers";
import type { SQL } from "bun";
import { parseJsonField, TS_ISO_FMT } from "../http.ts";
import {
  addCurrencyAtoms,
  addSlotCounts,
  buildTimeline,
  classifyFailureKind,
  computeCacheHitRate,
  computeRate,
  emptyFailureBreakdown,
  isChannelFailureKind,
  roundNullable,
  WINDOW_SPECS,
  type FailureBreakdown,
  type HealthWindow,
  type SlotAccumulator,
} from "./admin-channel-health-metrics.ts";

type SummaryChannelRow = {
  id: string;
  name: string;
  provider_preset: string;
  enabled: boolean;
  auto_disabled_reason: string | null;
  soft_budget_usd_atoms: string | null;
  soft_budget_currency: string;
  soft_budget_window: "DAILY" | "MONTHLY" | null;
  upstream_balance_snapshot: UpstreamBalanceSnapshot | string | null;
  priority: number;
  weight: number;
};

type KeyDetailRow = {
  id: string;
  channel_id: string;
  label: string;
  secret_hint: string;
  weight: number;
  enabled: boolean;
  cooldown_until: string | null;
  cooldown_until_ms: string | null;
  consecutive_failures: number;
  last_error_code: string | null;
};

type RouteJoinRow = {
  route_id: string;
  model_id: string;
  model_public_id: string;
  upstream_model_id: string;
  channel_id: string;
  channel_name: string;
  provider_preset: string;
  priority: number;
  weight: number;
  route_enabled: boolean;
  channel_enabled: boolean;
  model_enabled: boolean;
};

type ChargeChannelAggRow = {
  channel_id: string;
  request_count: string;
  settled_count: string;
  error_count: string;
  unlogged_error_count?: string | undefined;
  avg_latency_ms: string | null;
  p50_latency_ms: string | null;
  p95_latency_ms: string | null;
  p99_latency_ms: string | null;
  avg_ttft_ms: string | null;
  p50_ttft_ms: string | null;
  p95_ttft_ms: string | null;
  input_tokens: string;
  cache_read_tokens: string;
  supplier_cost_usd_atoms: string;
};

type ChargeRouteAggRow = {
  channel_id: string;
  model_id: string;
  request_count: string;
  settled_count: string;
  error_count: string;
  unlogged_error_count?: string | undefined;
  p50_ttft_ms: string | null;
  p95_ttft_ms: string | null;
  p99_latency_ms: string | null;
  input_tokens: string;
  cache_read_tokens: string;
};

type ChargeSlotRow = {
  channel_id: string;
  model_id: string;
  slot_idx: number;
  settled_count: string;
  error_count: string;
  error_code: string | null;
};

type SubsidyAggRow = {
  channel_id: string;
  model_id: string;
  customer_currency: string;
  subsidy_atoms: string;
};

type LogAttemptFailRow = {
  channel_id: string;
  model_public_id: string;
  slot_idx: number;
  http_status: number;
  retry_kind: string | null;
  error_code: string | null;
  is_failover: boolean;
};

type RawHealthEventRow = Omit<ChannelHealthEventView, "detail"> & {
  detail: Record<string, unknown> | string;
};

export async function queryChannelHealthSummary(
  db: SQL,
  query: {
    readonly window: HealthWindow;
    readonly channel_id?: string | undefined;
    readonly model?: string | undefined;
  },
) {
  const spec = WINDOW_SPECS[query.window];
  const nowMs = Date.now();
  const alignedEndMs = Math.ceil(nowMs / spec.slotMs) * spec.slotMs;
  const windowStartMs = alignedEndMs - spec.windowMs;
  const windowStartIso = new Date(windowStartMs).toISOString();
  const slotSec = spec.slotMs / 1000;
  const filterChannelId = query.channel_id ?? null;
  const filterModel = query.model ?? null;

  const [
    channels,
    keyRows,
    routes,
    overrides,
    channelChargeAggs,
    routeChargeAggs,
    chargeSlots,
    subsidyAggs,
    logFails,
    latestEvents,
  ] = await Promise.all([
    db<SummaryChannelRow[]>`
      SELECT
        id, name, provider_preset, enabled, auto_disabled_reason,
        soft_budget_usd_atoms::text, soft_budget_currency, soft_budget_window,
        upstream_balance_snapshot, priority, weight
      FROM public.channels
      WHERE (${filterChannelId}::uuid IS NULL OR id = ${filterChannelId}::uuid)
      ORDER BY priority DESC, created_at ASC
    `,
    db<KeyDetailRow[]>`
      SELECT
        id,
        channel_id,
        label,
        secret_hint,
        weight,
        enabled,
        to_char(cooldown_until AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS cooldown_until,
        (EXTRACT(EPOCH FROM cooldown_until) * 1000)::bigint::text AS cooldown_until_ms,
        consecutive_failures,
        last_error_code
      FROM public.channel_keys
      WHERE (${filterChannelId}::uuid IS NULL OR channel_id = ${filterChannelId}::uuid)
      ORDER BY weight DESC, created_at ASC
    `,
    db<RouteJoinRow[]>`
      SELECT
        r.id AS route_id,
        r.model_id,
        m.public_id AS model_public_id,
        r.upstream_model_id,
        r.channel_id,
        c.name AS channel_name,
        c.provider_preset,
        r.priority,
        r.weight,
        r.enabled AS route_enabled,
        c.enabled AS channel_enabled,
        m.enabled AS model_enabled
      FROM public.model_routes r
      JOIN public.models m ON m.id = r.model_id
      JOIN public.channels c ON c.id = r.channel_id
      WHERE (${filterChannelId}::uuid IS NULL OR r.channel_id = ${filterChannelId}::uuid)
        AND (${filterModel}::text IS NULL OR m.public_id = ${filterModel}::text)
      ORDER BY r.priority DESC, r.weight DESC, m.public_id ASC, c.name ASC
    `,
    db<ChannelRuntimeOverrideView[]>`
      SELECT
        channel_id, forced_status, weight_override, priority_override, reason,
        to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        updated_by_user_id,
        to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      FROM public.channel_runtime_overrides
      WHERE (expires_at IS NULL OR expires_at > now())
        AND (${filterChannelId}::uuid IS NULL OR channel_id = ${filterChannelId}::uuid)
    `,
    db<ChargeChannelAggRow[]>`
      SELECT
        uc.channel_id,
        count(*)::text AS request_count,
        count(*) FILTER (WHERE uc.status = 'SETTLED')::text AS settled_count,
        count(*) FILTER (WHERE uc.status = 'ERROR')::text AS error_count,
        count(*) FILTER (
          WHERE uc.status = 'ERROR'
            AND NOT EXISTS (
              SELECT 1
              FROM public.inference_request_logs l
              WHERE l.request_id = uc.request_id
                AND l.started_at >= ${windowStartIso}::timestamptz
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(l.attempts) AS att
                  WHERE (att->>'channel_id') = uc.channel_id::text
                    AND coalesce((att->>'status')::int, l.http_status) >= 400
                )
            )
        )::text AS unlogged_error_count,
        avg(uc.latency_ms)::text AS avg_latency_ms,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY uc.latency_ms)::text AS p50_latency_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY uc.latency_ms)::text AS p95_latency_ms,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY uc.latency_ms)::text AS p99_latency_ms,
        avg(uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS avg_ttft_ms,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS p50_ttft_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS p95_ttft_ms,
        coalesce(sum(uc.input_tokens), 0)::text AS input_tokens,
        coalesce(sum(uc.cache_read_tokens), 0)::text AS cache_read_tokens,
        coalesce(sum(uc.supplier_cost_usd_atoms), 0)::text AS supplier_cost_usd_atoms
      FROM public.usage_charges uc
      LEFT JOIN public.models m ON m.id = uc.model_id
      WHERE uc.channel_id IS NOT NULL
        AND uc.created_at >= ${windowStartIso}::timestamptz
        AND (${filterChannelId}::uuid IS NULL OR uc.channel_id = ${filterChannelId}::uuid)
        AND (${filterModel}::text IS NULL OR m.public_id = ${filterModel}::text)
      GROUP BY uc.channel_id
    `,
    db<ChargeRouteAggRow[]>`
      SELECT
        uc.channel_id,
        uc.model_id,
        count(*)::text AS request_count,
        count(*) FILTER (WHERE uc.status = 'SETTLED')::text AS settled_count,
        count(*) FILTER (WHERE uc.status = 'ERROR')::text AS error_count,
        count(*) FILTER (
          WHERE uc.status = 'ERROR'
            AND NOT EXISTS (
              SELECT 1
              FROM public.inference_request_logs l
              WHERE l.request_id = uc.request_id
                AND l.started_at >= ${windowStartIso}::timestamptz
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(l.attempts) AS att
                  WHERE (att->>'channel_id') = uc.channel_id::text
                    AND coalesce((att->>'status')::int, l.http_status) >= 400
                )
            )
        )::text AS unlogged_error_count,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS p50_ttft_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY uc.ttft_ms) FILTER (WHERE uc.ttft_ms IS NOT NULL)::text AS p95_ttft_ms,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY uc.latency_ms)::text AS p99_latency_ms,
        coalesce(sum(uc.input_tokens), 0)::text AS input_tokens,
        coalesce(sum(uc.cache_read_tokens), 0)::text AS cache_read_tokens
      FROM public.usage_charges uc
      LEFT JOIN public.models m ON m.id = uc.model_id
      WHERE uc.channel_id IS NOT NULL
        AND uc.created_at >= ${windowStartIso}::timestamptz
        AND (${filterChannelId}::uuid IS NULL OR uc.channel_id = ${filterChannelId}::uuid)
        AND (${filterModel}::text IS NULL OR m.public_id = ${filterModel}::text)
      GROUP BY uc.channel_id, uc.model_id
    `,
    db<ChargeSlotRow[]>`
      SELECT
        uc.channel_id,
        uc.model_id,
        least(
          ${spec.slotCount - 1},
          greatest(0, floor(EXTRACT(EPOCH FROM (uc.created_at - ${windowStartIso}::timestamptz)) / ${slotSec})::int)
        ) AS slot_idx,
        count(*) FILTER (WHERE uc.status = 'SETTLED')::text AS settled_count,
        count(*) FILTER (
          WHERE uc.status = 'ERROR'
            AND NOT EXISTS (
              SELECT 1
              FROM public.inference_request_logs l
              WHERE l.request_id = uc.request_id
                AND l.started_at >= ${windowStartIso}::timestamptz
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(l.attempts) AS att
                  WHERE (att->>'channel_id') = uc.channel_id::text
                    AND coalesce((att->>'status')::int, l.http_status) >= 400
                )
            )
        )::text AS error_count,
        uc.error_code
      FROM public.usage_charges uc
      LEFT JOIN public.models m ON m.id = uc.model_id
      WHERE uc.channel_id IS NOT NULL
        AND uc.created_at >= ${windowStartIso}::timestamptz
        AND (${filterChannelId}::uuid IS NULL OR uc.channel_id = ${filterChannelId}::uuid)
        AND (${filterModel}::text IS NULL OR m.public_id = ${filterModel}::text)
      GROUP BY uc.channel_id, uc.model_id, slot_idx, uc.error_code
    `,
    db<SubsidyAggRow[]>`
      SELECT
        uc.channel_id,
        uc.model_id,
        uc.customer_currency,
        sum(uc.subsidy_atoms)::text AS subsidy_atoms
      FROM public.usage_charges uc
      LEFT JOIN public.models m ON m.id = uc.model_id
      WHERE uc.channel_id IS NOT NULL
        AND uc.subsidy_atoms > 0
        AND uc.created_at >= ${windowStartIso}::timestamptz
        AND (${filterChannelId}::uuid IS NULL OR uc.channel_id = ${filterChannelId}::uuid)
        AND (${filterModel}::text IS NULL OR m.public_id = ${filterModel}::text)
      GROUP BY uc.channel_id, uc.model_id, uc.customer_currency
    `,
    db<LogAttemptFailRow[]>`
      SELECT
        (att->>'channel_id') AS channel_id,
        l.model_public_id,
        least(
          ${spec.slotCount - 1},
          greatest(0, floor(EXTRACT(EPOCH FROM (l.started_at - ${windowStartIso}::timestamptz)) / ${slotSec})::int)
        ) AS slot_idx,
        coalesce((att->>'status')::int, l.http_status) AS http_status,
        att->>'retry_kind' AS retry_kind,
        coalesce(att->>'error_code', l.error_code) AS error_code,
        (att->>'retry_kind' IS NOT NULL OR jsonb_array_length(l.attempts) > 1) AS is_failover
      FROM public.inference_request_logs l
      CROSS JOIN LATERAL jsonb_array_elements(l.attempts) AS att
      WHERE l.started_at >= ${windowStartIso}::timestamptz
        AND coalesce((att->>'status')::int, l.http_status) >= 400
        AND (att->>'channel_id') IS NOT NULL
        AND (${filterChannelId}::uuid IS NULL OR (att->>'channel_id') = ${filterChannelId}::text)
        AND (${filterModel}::text IS NULL OR l.model_public_id = ${filterModel}::text)
    `,
    db<RawHealthEventRow[]>`
      SELECT DISTINCT ON (channel_id)
        id, channel_id, channel_key_id, event_type, http_status, latency_ms, error_code, detail,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.channel_health_events
      WHERE (${filterChannelId}::uuid IS NULL OR channel_id = ${filterChannelId}::uuid)
      ORDER BY channel_id, created_at DESC, id DESC
    `,
  ]);

  const keysByChannel = new Map<string, KeyDetailRow[]>();
  for (const row of keyRows) {
    let list = keysByChannel.get(row.channel_id);
    if (!list) {
      list = [];
      keysByChannel.set(row.channel_id, list);
    }
    list.push(row);
  }
  const overrideMap = new Map(overrides.map((row) => [row.channel_id, row]));
  const channelMetricMap = new Map(channelChargeAggs.map((row) => [row.channel_id, row]));
  const routeMetricMap = new Map(
    routeChargeAggs.map((row) => [`${row.channel_id}:${row.model_id}`, row]),
  );
  const eventMap = new Map(
    latestEvents.map((row) => [
      row.channel_id,
      {
        id: row.id,
        channel_id: row.channel_id,
        channel_key_id: row.channel_key_id,
        event_type: row.event_type,
        http_status: row.http_status,
        latency_ms: row.latency_ms,
        error_code: row.error_code,
        detail: parseJsonField<Record<string, unknown>>(row.detail, {}),
        created_at: row.created_at,
      },
    ]),
  );

  const channelSlots = new Map<string, Map<number, SlotAccumulator>>();
  const routeSlotsByModelId = new Map<string, Map<number, SlotAccumulator>>();
  const channelFailuresMap = new Map<string, FailureBreakdown>();
  const channelExtraFails = new Map<
    string,
    { failures: number; rateLimited429: number; failoverOut: number }
  >();
  const routeExtraFailsByPublicId = new Map<
    string,
    { failures: number; rateLimited429: number; failoverOut: number }
  >();
  const routeLogSlotsByPublicId = new Map<string, Map<number, SlotAccumulator>>();

  const getSlotMap = (outer: Map<string, Map<number, SlotAccumulator>>, key: string) => {
    let m = outer.get(key);
    if (!m) {
      m = new Map();
      outer.set(key, m);
    }
    return m;
  };
  const getBreakdown = (channelId: string) => {
    let b = channelFailuresMap.get(channelId);
    if (!b) {
      b = emptyFailureBreakdown();
      channelFailuresMap.set(channelId, b);
    }
    return b;
  };
  const getExtra = (
    map: Map<string, { failures: number; rateLimited429: number; failoverOut: number }>,
    key: string,
  ) => {
    let cur = map.get(key);
    if (!cur) {
      cur = { failures: 0, rateLimited429: 0, failoverOut: 0 };
      map.set(key, cur);
    }
    return cur;
  };

  for (const row of chargeSlots) {
    const settled = Number(row.settled_count);
    const errs = Number(row.error_count);
    const kind = errs > 0 ? classifyFailureKind(null, null, row.error_code) : null;
    const is429 = kind === "rate_limited_429" ? errs : 0;
    const chFails = kind && isChannelFailureKind(kind) ? errs : 0;
    addSlotCounts(getSlotMap(channelSlots, row.channel_id), row.slot_idx, settled, chFails, is429);
    addSlotCounts(
      getSlotMap(routeSlotsByModelId, `${row.channel_id}:${row.model_id}`),
      row.slot_idx,
      settled,
      chFails,
      is429,
    );
    if (kind && errs > 0) {
      getBreakdown(row.channel_id)[kind] += errs;
    }
  }

  for (const row of logFails) {
    const kind = classifyFailureKind(row.http_status, row.retry_kind, row.error_code);
    getBreakdown(row.channel_id)[kind] += 1;
    if (!isChannelFailureKind(kind)) continue;
    const is429 = kind === "rate_limited_429" ? 1 : 0;
    const chEx = getExtra(channelExtraFails, row.channel_id);
    chEx.failures += 1;
    chEx.rateLimited429 += is429;
    if (row.is_failover) chEx.failoverOut += 1;

    const rKey = `${row.channel_id}:${row.model_public_id}`;
    const rEx = getExtra(routeExtraFailsByPublicId, rKey);
    rEx.failures += 1;
    rEx.rateLimited429 += is429;
    if (row.is_failover) rEx.failoverOut += 1;

    addSlotCounts(getSlotMap(channelSlots, row.channel_id), row.slot_idx, 0, 1, is429);
    addSlotCounts(getSlotMap(routeLogSlotsByPublicId, rKey), row.slot_idx, 0, 1, is429);
  }

  const subsidyByChannel = new Map<string, Record<string, string>>();
  const subsidyByRoute = new Map<string, Record<string, string>>();
  const overallSubsidy: Record<string, string> = {};
  for (const row of subsidyAggs) {
    let chSub = subsidyByChannel.get(row.channel_id);
    if (!chSub) {
      chSub = {};
      subsidyByChannel.set(row.channel_id, chSub);
    }
    addCurrencyAtoms(chSub, row.customer_currency, row.subsidy_atoms);

    const rKey = `${row.channel_id}:${row.model_id}`;
    let rSub = subsidyByRoute.get(rKey);
    if (!rSub) {
      rSub = {};
      subsidyByRoute.set(rKey, rSub);
    }
    addCurrencyAtoms(rSub, row.customer_currency, row.subsidy_atoms);
    addCurrencyAtoms(overallSubsidy, row.customer_currency, row.subsidy_atoms);
  }

  const summaryCounts = {
    healthy: 0,
    degraded: 0,
    open: 0,
    draining: 0,
    deweighted: 0,
    disabled: 0,
    auto_disabled: 0,
  };

  let overallAttempts = 0;
  let overallSettled = 0;
  let overallFailures = 0;
  let overall429 = 0;
  let overallFailoverOut = 0;

  const channelStatusById = new Map<
    string,
    {
      status: "healthy" | "degraded" | "open" | "draining" | "disabled" | "auto_disabled";
      keys: { total: number; enabled: number; healthy: number; cooled: number };
      override: ChannelRuntimeOverrideView | null;
      balance: UpstreamBalanceSnapshot | null;
    }
  >();

  const items = channels.map((ch) => {
    const chKeys = keysByChannel.get(ch.id) ?? [];
    const totalKeys = chKeys.length;
    let enabledKeys = 0;
    let healthyKeys = 0;
    let cooledKeys = 0;
    const keyDetails = chKeys.map((k) => {
      const cdMs = k.cooldown_until_ms ? Number(k.cooldown_until_ms) : 0;
      const cooldownRemainingMs = k.enabled && cdMs > nowMs ? cdMs - nowMs : 0;
      if (k.enabled) {
        enabledKeys += 1;
        if (cooldownRemainingMs > 0) cooledKeys += 1;
        else healthyKeys += 1;
      }
      return {
        id: k.id,
        label: k.label,
        secret_hint: k.secret_hint,
        weight: k.weight,
        enabled: k.enabled,
        cooldown_until: k.cooldown_until,
        cooldown_remaining_ms: cooldownRemainingMs,
        consecutive_failures: k.consecutive_failures,
        last_error_code: k.last_error_code,
      };
    });

    const override = overrideMap.get(ch.id) ?? null;
    const m = channelMetricMap.get(ch.id);
    const chargeSettled = Number(m?.settled_count ?? "0");
    const chargeErrors = Number(m?.error_count ?? "0");
    const unloggedChargeErrors = Number(m?.unlogged_error_count ?? m?.error_count ?? "0");
    const extra = channelExtraFails.get(ch.id);
    const failuresTotal = unloggedChargeErrors + (extra?.failures ?? 0);
    const attemptsTotal = chargeSettled + failuresTotal;
    const breakdown = channelFailuresMap.get(ch.id) ?? emptyFailureBreakdown();
    const rateLimited429 = breakdown.rate_limited_429;
    const failoverOut = extra?.failoverOut ?? 0;
    const completeRate = computeRate(chargeSettled, attemptsTotal);
    const reqCount = Number(m?.request_count ?? "0");
    const errRate =
      attemptsTotal > 0 ? Math.round((failuresTotal / attemptsTotal) * 10_000) / 10_000 : 0;

    let status: "healthy" | "degraded" | "open" | "draining" | "disabled" | "auto_disabled" =
      "healthy";
    if (!ch.enabled) {
      status = ch.auto_disabled_reason ? "auto_disabled" : "disabled";
    } else if (override?.forced_status === "DISABLED") {
      status = "disabled";
    } else if (override?.forced_status === "DRAINING") {
      status = "draining";
    } else if (enabledKeys > 0 && healthyKeys === 0) {
      status = "open";
    } else if (
      cooledKeys > 0 ||
      (attemptsTotal >= 5 && completeRate !== null && completeRate < 0.9)
    ) {
      status = "degraded";
    }

    summaryCounts[status] += 1;
    if (
      override &&
      override.forced_status === "NORMAL" &&
      (override.weight_override !== null || override.priority_override !== null)
    ) {
      summaryCounts.deweighted += 1;
    }

    overallAttempts += attemptsTotal;
    overallSettled += chargeSettled;
    overallFailures += failuresTotal;
    overall429 += rateLimited429;
    overallFailoverOut += failoverOut;

    const balanceSnapshot: UpstreamBalanceSnapshot | null =
      ch.upstream_balance_snapshot === null || ch.upstream_balance_snapshot === undefined
        ? null
        : parseJsonField<UpstreamBalanceSnapshot | null>(ch.upstream_balance_snapshot, null);

    const keysSummary = {
      total: totalKeys,
      enabled: enabledKeys,
      healthy: healthyKeys,
      cooled: cooledKeys,
    };
    channelStatusById.set(ch.id, { status, keys: keysSummary, override, balance: balanceSnapshot });

    const recentMetrics = {
      request_count: reqCount,
      error_count: chargeErrors,
      error_rate: reqCount > 0 ? Math.round((chargeErrors / reqCount) * 10_000) / 10_000 : errRate,
      avg_latency_ms: roundNullable(m?.avg_latency_ms ?? null),
      avg_ttft_ms: roundNullable(m?.avg_ttft_ms ?? null),
      supplier_cost_usd_atoms: m?.supplier_cost_usd_atoms ?? "0",
    };

    return {
      channel_id: ch.id,
      channel_name: ch.name,
      provider_preset: ch.provider_preset,
      enabled: ch.enabled,
      status,
      priority: ch.priority,
      weight: ch.weight,
      auto_disabled_reason: ch.auto_disabled_reason,
      soft_budget_usd_atoms: ch.soft_budget_usd_atoms,
      soft_budget_currency: ch.soft_budget_currency,
      soft_budget_window: ch.soft_budget_window,
      upstream_balance_snapshot: balanceSnapshot,
      keys: keysSummary,
      key_details: keyDetails,
      runtime_override: override,
      metrics: recentMetrics,
      metrics_24h: recentMetrics,
      attempts_total: attemptsTotal,
      complete_deliveries: chargeSettled,
      channel_failures_total: failuresTotal,
      rate_limited_429: rateLimited429,
      complete_rate: completeRate,
      p50_ttft_ms: roundNullable(m?.p50_ttft_ms ?? null),
      p95_ttft_ms: roundNullable(m?.p95_ttft_ms ?? null),
      p50_latency_ms: roundNullable(m?.p50_latency_ms ?? null),
      p95_latency_ms: roundNullable(m?.p95_latency_ms ?? null),
      p99_latency_ms: roundNullable(m?.p99_latency_ms ?? null),
      cache_hit_rate: computeCacheHitRate(m?.input_tokens, m?.cache_read_tokens),
      failover_out_total: failoverOut,
      subsidy_loss_by_currency: subsidyByChannel.get(ch.id) ?? {},
      failures: breakdown,
      timeline: buildTimeline(channelSlots.get(ch.id), windowStartMs, spec),
      last_event: eventMap.get(ch.id) ?? null,
    };
  });

  const routeItems = routes.map((r) => {
    const chInfo = channelStatusById.get(r.channel_id);
    const rm = routeMetricMap.get(`${r.channel_id}:${r.model_id}`);
    const extra = routeExtraFailsByPublicId.get(`${r.channel_id}:${r.model_public_id}`);
    const settled = Number(rm?.settled_count ?? "0");
    const unloggedChargeErrs = Number(rm?.unlogged_error_count ?? rm?.error_count ?? "0");
    const failures = unloggedChargeErrs + (extra?.failures ?? 0);
    const attempts = settled + failures;
    const completeRate = computeRate(settled, attempts);
    const enabled = r.route_enabled && r.channel_enabled && r.model_enabled;
    const baseStatus = chInfo?.status ?? (enabled ? "healthy" : "disabled");
    const effectiveStatus = !enabled
      ? baseStatus === "auto_disabled"
        ? "auto_disabled"
        : "disabled"
      : baseStatus === "healthy" && attempts >= 5 && completeRate !== null && completeRate < 0.9
        ? "degraded"
        : baseStatus;

    const mergedSlots = new Map<number, SlotAccumulator>();
    const chargeSlotMap = routeSlotsByModelId.get(`${r.channel_id}:${r.model_id}`);
    if (chargeSlotMap) {
      for (const [idx, acc] of chargeSlotMap) {
        addSlotCounts(mergedSlots, idx, acc.settled, acc.failures, acc.rateLimited429);
      }
    }
    const logSlotMap = routeLogSlotsByPublicId.get(`${r.channel_id}:${r.model_public_id}`);
    if (logSlotMap) {
      for (const [idx, acc] of logSlotMap) {
        addSlotCounts(mergedSlots, idx, acc.settled, acc.failures, acc.rateLimited429);
      }
    }

    return {
      route_id: r.route_id,
      model_id: r.model_id,
      model: r.model_public_id,
      upstream_model: r.upstream_model_id,
      channel_id: r.channel_id,
      channel_name: r.channel_name,
      provider_preset: r.provider_preset,
      priority: r.priority,
      weight: r.weight,
      enabled,
      status: effectiveStatus,
      runtime_override: chInfo?.override ?? null,
      keys: chInfo?.keys ?? { total: 0, enabled: 0, healthy: 0, cooled: 0 },
      upstream_balance_snapshot: chInfo?.balance ?? null,
      attempts_total: attempts,
      complete_deliveries: settled,
      channel_failures_total: failures,
      rate_limited_429: extra?.rateLimited429 ?? 0,
      complete_rate: completeRate,
      p50_ttft_ms: roundNullable(rm?.p50_ttft_ms ?? null),
      p95_ttft_ms: roundNullable(rm?.p95_ttft_ms ?? null),
      p99_latency_ms: roundNullable(rm?.p99_latency_ms ?? null),
      cache_hit_rate: computeCacheHitRate(rm?.input_tokens, rm?.cache_read_tokens),
      failover_out_total: extra?.failoverOut ?? 0,
      subsidy_loss_by_currency: subsidyByRoute.get(`${r.channel_id}:${r.model_id}`) ?? {},
      timeline: buildTimeline(mergedSlots, windowStartMs, spec),
    };
  });

  const sampledRoutes = routeItems.filter((r) => r.attempts_total > 0).length;

  return {
    window: query.window,
    generated_at_ms: nowMs,
    summary_counts: summaryCounts,
    overall: {
      total_channels: items.length,
      total_routes: routeItems.length,
      sampled_routes: sampledRoutes,
      attempts_total: overallAttempts,
      complete_deliveries: overallSettled,
      channel_failures_total: overallFailures,
      rate_limited_429: overall429,
      complete_rate: computeRate(overallSettled, overallAttempts),
      failover_out_total: overallFailoverOut,
      subsidy_loss_by_currency: overallSubsidy,
    },
    routes: routeItems,
    items,
  };
}
