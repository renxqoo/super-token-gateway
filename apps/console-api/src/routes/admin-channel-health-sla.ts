import type { ChannelRuntimeOverrideView } from "@gateway/contracts";
import type { UpstreamBalanceSnapshot } from "@gateway/providers";
import type { SQL } from "bun";
import { parseJsonField } from "../http.ts";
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
import {
  queryChannelHealthSlaData,
  resolveChannelStatus,
  summarizeChannelKeys,
  type ChannelHealthStatus,
  type KeyDetailRow,
} from "./admin-channel-health-sla-sql.ts";

type ExtraFailCounters = { failures: number; rateLimited429: number; failoverOut: number };
type ChannelStatusEntry = {
  status: ChannelHealthStatus;
  keys: { total: number; enabled: number; healthy: number; cooled: number };
  override: ChannelRuntimeOverrideView | null;
  balance: UpstreamBalanceSnapshot | null;
};

function getOrCreateSlotMap(
  outer: Map<string, Map<number, SlotAccumulator>>,
  key: string,
): Map<number, SlotAccumulator> {
  const existing = outer.get(key);
  if (existing) return existing;
  const created = new Map<number, SlotAccumulator>();
  outer.set(key, created);
  return created;
}

function getOrCreateExtra(map: Map<string, ExtraFailCounters>, key: string): ExtraFailCounters {
  const existing = map.get(key);
  if (existing) return existing;
  const created: ExtraFailCounters = { failures: 0, rateLimited429: 0, failoverOut: 0 };
  map.set(key, created);
  return created;
}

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
  const windowStartMs = Math.ceil(nowMs / spec.slotMs) * spec.slotMs - spec.windowMs;
  const windowStartIso = new Date(windowStartMs).toISOString();

  const {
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
  } = await queryChannelHealthSlaData(db, {
    windowStartIso,
    slotSec: spec.slotMs / 1000,
    slotCount: spec.slotCount,
    filterChannelId: query.channel_id ?? null,
    filterModel: query.model ?? null,
  });

  const keysByChannel = new Map<string, KeyDetailRow[]>();
  for (const row of keyRows) {
    const list = keysByChannel.get(row.channel_id) ?? [];
    list.push(row);
    keysByChannel.set(row.channel_id, list);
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
  const routeCharge429ByModelId = new Map<string, number>();
  const channelFailuresMap = new Map<string, FailureBreakdown>();
  const channelExtraFails = new Map<string, ExtraFailCounters>();
  const routeExtraFailsByPublicId = new Map<string, ExtraFailCounters>();
  const routeLogSlotsByPublicId = new Map<string, Map<number, SlotAccumulator>>();

  const getBreakdown = (channelId: string) => {
    let breakdown = channelFailuresMap.get(channelId);
    if (!breakdown) {
      breakdown = emptyFailureBreakdown();
      channelFailuresMap.set(channelId, breakdown);
    }
    return breakdown;
  };

  for (const row of chargeSlots) {
    const settled = Number(row.settled_count);
    const errs = Number(row.error_count);
    const kind = errs > 0 ? classifyFailureKind(null, null, row.error_code) : null;
    const is429 = kind === "rate_limited_429" ? errs : 0;
    const chFails = kind && isChannelFailureKind(kind) ? errs : 0;
    const routeModelKey = `${row.channel_id}:${row.model_id}`;
    addSlotCounts(
      getOrCreateSlotMap(channelSlots, row.channel_id),
      row.slot_idx,
      settled,
      chFails,
      is429,
    );
    addSlotCounts(
      getOrCreateSlotMap(routeSlotsByModelId, routeModelKey),
      row.slot_idx,
      settled,
      chFails,
      is429,
    );
    if (is429 > 0) {
      routeCharge429ByModelId.set(
        routeModelKey,
        (routeCharge429ByModelId.get(routeModelKey) ?? 0) + is429,
      );
    }
    if (kind && errs > 0) getBreakdown(row.channel_id)[kind] += errs;
  }

  for (const row of logFails) {
    const count = Math.max(1, Number(row.attempt_count ?? 1));
    const kind = classifyFailureKind(row.http_status, row.retry_kind, row.error_code);
    getBreakdown(row.channel_id)[kind] += count;
    if (!isChannelFailureKind(kind)) continue;
    const is429 = kind === "rate_limited_429" ? count : 0;
    const chEx = getOrCreateExtra(channelExtraFails, row.channel_id);
    chEx.failures += count;
    chEx.rateLimited429 += is429;
    if (row.is_failover) chEx.failoverOut += count;

    const rKey = `${row.channel_id}:${row.model_public_id}`;
    const rEx = getOrCreateExtra(routeExtraFailsByPublicId, rKey);
    rEx.failures += count;
    rEx.rateLimited429 += is429;
    if (row.is_failover) rEx.failoverOut += count;

    addSlotCounts(getOrCreateSlotMap(channelSlots, row.channel_id), row.slot_idx, 0, count, is429);
    addSlotCounts(getOrCreateSlotMap(routeLogSlotsByPublicId, rKey), row.slot_idx, 0, count, is429);
  }

  const subsidyByChannel = new Map<string, Record<string, string>>();
  const subsidyByRoute = new Map<string, Record<string, string>>();
  const overallSubsidy: Record<string, string> = {};
  for (const row of subsidyAggs) {
    const chSub = subsidyByChannel.get(row.channel_id) ?? {};
    addCurrencyAtoms(chSub, row.customer_currency, row.subsidy_atoms);
    subsidyByChannel.set(row.channel_id, chSub);

    const rKey = `${row.channel_id}:${row.model_id}`;
    const rSub = subsidyByRoute.get(rKey) ?? {};
    addCurrencyAtoms(rSub, row.customer_currency, row.subsidy_atoms);
    subsidyByRoute.set(rKey, rSub);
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
  const channelStatusById = new Map<string, ChannelStatusEntry>();

  const items = channels.map((ch) => {
    const { summary: keysSummary, details: keyDetails } = summarizeChannelKeys(
      keysByChannel.get(ch.id) ?? [],
      nowMs,
    );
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

    const status = resolveChannelStatus({
      enabled: ch.enabled,
      autoDisabledReason: ch.auto_disabled_reason,
      override,
      enabledKeys: keysSummary.enabled,
      healthyKeys: keysSummary.healthy,
      cooledKeys: keysSummary.cooled,
      attemptsTotal,
      completeRate,
    });
    summaryCounts[status] += 1;
    if (
      override?.forced_status === "NORMAL" &&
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
    channelStatusById.set(ch.id, { status, keys: keysSummary, override, balance: balanceSnapshot });

    const windowMetrics = {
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
      metrics: windowMetrics,
      metrics_24h: windowMetrics,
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
    const routeModelKey = `${r.channel_id}:${r.model_id}`;
    const rm = routeMetricMap.get(routeModelKey);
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
    for (const src of [
      routeSlotsByModelId.get(routeModelKey),
      routeLogSlotsByPublicId.get(`${r.channel_id}:${r.model_public_id}`),
    ]) {
      if (!src) continue;
      for (const [idx, acc] of src) {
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
      rate_limited_429:
        (routeCharge429ByModelId.get(routeModelKey) ?? 0) + (extra?.rateLimited429 ?? 0),
      complete_rate: completeRate,
      p50_ttft_ms: roundNullable(rm?.p50_ttft_ms ?? null),
      p95_ttft_ms: roundNullable(rm?.p95_ttft_ms ?? null),
      p99_latency_ms: roundNullable(rm?.p99_latency_ms ?? null),
      cache_hit_rate: computeCacheHitRate(rm?.input_tokens, rm?.cache_read_tokens),
      failover_out_total: extra?.failoverOut ?? 0,
      subsidy_loss_by_currency: subsidyByRoute.get(routeModelKey) ?? {},
      timeline: buildTimeline(mergedSlots, windowStartMs, spec),
    };
  });

  return {
    window: query.window,
    generated_at_ms: nowMs,
    summary_counts: summaryCounts,
    overall: {
      total_channels: items.length,
      total_routes: routeItems.length,
      sampled_routes: routeItems.filter((r) => r.attempts_total > 0).length,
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
