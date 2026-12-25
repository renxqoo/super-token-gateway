import type { ChannelHealthEventView, ChannelRuntimeOverrideView } from "@gateway/contracts";
import type { UpstreamBalanceSnapshot } from "@gateway/providers";
import type { SQL } from "bun";
import { parseJsonField, TS_ISO_FMT } from "../http.ts";

export type SummaryChannelRow = {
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

export type KeyDetailRow = {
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

export type RouteJoinRow = {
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

export type ChargeChannelAggRow = {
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

export type ChargeRouteAggRow = {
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

export type ChargeSlotRow = {
  channel_id: string;
  model_id: string;
  slot_idx: number;
  settled_count: string;
  error_count: string;
  error_code: string | null;
};

export type SubsidyAggRow = {
  channel_id: string;
  model_id: string;
  customer_currency: string;
  subsidy_atoms: string;
};

export type LogAttemptFailRow = {
  channel_id: string;
  model_public_id: string;
  slot_idx: number;
  http_status: number | null;
  retry_kind: string | null;
  error_code: string | null;
  is_failover: boolean;
  attempt_count?: number | undefined;
};

export type RawHealthEventRow = Omit<ChannelHealthEventView, "detail"> & {
  detail: Record<string, unknown> | string;
};

type UnifiedSlaAggRow = {
  channel_aggs: ChargeChannelAggRow[] | string;
  route_aggs: ChargeRouteAggRow[] | string;
  charge_slots: ChargeSlotRow[] | string;
  subsidy_aggs: SubsidyAggRow[] | string;
  log_fails: LogAttemptFailRow[] | string;
};

export type ChannelHealthSlaQueryResult = {
  readonly channels: SummaryChannelRow[];
  readonly keyRows: KeyDetailRow[];
  readonly routes: RouteJoinRow[];
  readonly overrides: ChannelRuntimeOverrideView[];
  readonly channelChargeAggs: ChargeChannelAggRow[];
  readonly routeChargeAggs: ChargeRouteAggRow[];
  readonly chargeSlots: ChargeSlotRow[];
  readonly subsidyAggs: SubsidyAggRow[];
  readonly logFails: LogAttemptFailRow[];
  readonly latestEvents: RawHealthEventRow[];
};

export async function queryChannelHealthSlaData(
  db: SQL,
  input: {
    readonly windowStartIso: string;
    readonly slotSec: number;
    readonly slotCount: number;
    readonly filterChannelId: string | null;
    readonly filterModel: string | null;
  },
): Promise<ChannelHealthSlaQueryResult> {
  const { windowStartIso, slotSec, slotCount, filterChannelId, filterModel } = input;
  const maxSlotIdx = slotCount - 1;

  const [channels, keyRows, routes, overrides, unifiedRows, latestEvents] = await Promise.all([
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
    db<UnifiedSlaAggRow[]>`
      WITH window_log_fails AS MATERIALIZED (
        SELECT
          l.request_id,
          (att->>'channel_id') AS channel_id,
          l.model_public_id,
          least(
            ${maxSlotIdx},
            greatest(0, floor(EXTRACT(EPOCH FROM (l.started_at - ${windowStartIso}::timestamptz)) / ${slotSec})::int)
          ) AS slot_idx,
          coalesce((att->>'status')::int, l.http_status) AS http_status,
          att->>'retry_kind' AS retry_kind,
          coalesce(att->>'error_code', l.error_code) AS error_code,
          (att->>'retry_kind' IS NOT NULL OR jsonb_array_length(l.attempts) > 1) AS is_failover
        FROM public.inference_request_logs l
        CROSS JOIN LATERAL jsonb_array_elements(l.attempts) AS att
        WHERE l.started_at >= ${windowStartIso}::timestamptz
          AND (att->>'channel_id') IS NOT NULL
          AND (
            coalesce((att->>'status')::int, l.http_status) >= 400
            OR (
              coalesce((att->>'status')::int, 0) <= 0
              AND (
                att->>'retry_kind' IS NOT NULL
                OR coalesce(att->>'error_code', l.error_code) IS NOT NULL
              )
            )
          )
          AND (${filterChannelId}::uuid IS NULL OR (att->>'channel_id') = ${filterChannelId}::text)
          AND (${filterModel}::text IS NULL OR l.model_public_id = ${filterModel}::text)
      ),
      logged_failures AS MATERIALIZED (
        SELECT DISTINCT request_id, channel_id
        FROM window_log_fails
      ),
      window_charges AS MATERIALIZED (
        SELECT
          uc.channel_id,
          uc.model_id,
          uc.status,
          uc.error_code,
          uc.latency_ms,
          uc.ttft_ms,
          uc.input_tokens,
          uc.cache_read_tokens,
          uc.supplier_cost_usd_atoms,
          uc.customer_currency,
          uc.subsidy_atoms,
          least(
            ${maxSlotIdx},
            greatest(0, floor(EXTRACT(EPOCH FROM (uc.created_at - ${windowStartIso}::timestamptz)) / ${slotSec})::int)
          ) AS slot_idx,
          (uc.status = 'ERROR' AND lf.request_id IS NULL) AS is_unlogged_error
        FROM public.usage_charges uc
        LEFT JOIN public.models m ON m.id = uc.model_id
        LEFT JOIN logged_failures lf
          ON uc.status = 'ERROR'
         AND lf.request_id = uc.request_id
         AND lf.channel_id = uc.channel_id::text
        WHERE uc.channel_id IS NOT NULL
          AND uc.created_at >= ${windowStartIso}::timestamptz
          AND (${filterChannelId}::uuid IS NULL OR uc.channel_id = ${filterChannelId}::uuid)
          AND (${filterModel}::text IS NULL OR m.public_id = ${filterModel}::text)
      ),
      channel_aggs AS (
        SELECT
          channel_id,
          count(*)::text AS request_count,
          count(*) FILTER (WHERE status = 'SETTLED')::text AS settled_count,
          count(*) FILTER (WHERE status = 'ERROR')::text AS error_count,
          count(*) FILTER (WHERE is_unlogged_error)::text AS unlogged_error_count,
          avg(latency_ms)::text AS avg_latency_ms,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms)::text AS p50_latency_ms,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::text AS p95_latency_ms,
          percentile_cont(0.99) WITHIN GROUP (ORDER BY latency_ms)::text AS p99_latency_ms,
          avg(ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS avg_ttft_ms,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS p50_ttft_ms,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS p95_ttft_ms,
          coalesce(sum(input_tokens), 0)::text AS input_tokens,
          coalesce(sum(cache_read_tokens), 0)::text AS cache_read_tokens,
          coalesce(sum(supplier_cost_usd_atoms), 0)::text AS supplier_cost_usd_atoms
        FROM window_charges
        GROUP BY channel_id
      ),
      route_aggs AS (
        SELECT
          channel_id,
          model_id,
          count(*)::text AS request_count,
          count(*) FILTER (WHERE status = 'SETTLED')::text AS settled_count,
          count(*) FILTER (WHERE status = 'ERROR')::text AS error_count,
          count(*) FILTER (WHERE is_unlogged_error)::text AS unlogged_error_count,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS p50_ttft_ms,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS p95_ttft_ms,
          percentile_cont(0.99) WITHIN GROUP (ORDER BY latency_ms)::text AS p99_latency_ms,
          coalesce(sum(input_tokens), 0)::text AS input_tokens,
          coalesce(sum(cache_read_tokens), 0)::text AS cache_read_tokens
        FROM window_charges
        GROUP BY channel_id, model_id
      ),
      slot_aggs AS (
        SELECT
          channel_id,
          model_id,
          slot_idx,
          count(*) FILTER (WHERE status = 'SETTLED')::text AS settled_count,
          count(*) FILTER (WHERE is_unlogged_error)::text AS error_count,
          error_code
        FROM window_charges
        GROUP BY channel_id, model_id, slot_idx, error_code
      ),
      subsidy_aggs AS (
        SELECT
          channel_id,
          model_id,
          customer_currency,
          sum(subsidy_atoms)::text AS subsidy_atoms
        FROM window_charges
        WHERE subsidy_atoms > 0
        GROUP BY channel_id, model_id, customer_currency
      ),
      log_fail_aggs AS (
        SELECT
          channel_id,
          model_public_id,
          slot_idx,
          http_status,
          retry_kind,
          error_code,
          is_failover,
          count(*)::int AS attempt_count
        FROM window_log_fails
        GROUP BY channel_id, model_public_id, slot_idx, http_status, retry_kind, error_code, is_failover
      )
      SELECT
        coalesce((SELECT jsonb_agg(row_to_json(c)) FROM channel_aggs c), '[]'::jsonb) AS channel_aggs,
        coalesce((SELECT jsonb_agg(row_to_json(r)) FROM route_aggs r), '[]'::jsonb) AS route_aggs,
        coalesce((SELECT jsonb_agg(row_to_json(s)) FROM slot_aggs s), '[]'::jsonb) AS charge_slots,
        coalesce((SELECT jsonb_agg(row_to_json(u)) FROM subsidy_aggs u), '[]'::jsonb) AS subsidy_aggs,
        coalesce((SELECT jsonb_agg(row_to_json(f)) FROM log_fail_aggs f), '[]'::jsonb) AS log_fails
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

  const unified = unifiedRows[0];
  return {
    channels,
    keyRows,
    routes,
    overrides,
    channelChargeAggs: parseJsonField<ChargeChannelAggRow[]>(unified?.channel_aggs, []),
    routeChargeAggs: parseJsonField<ChargeRouteAggRow[]>(unified?.route_aggs, []),
    chargeSlots: parseJsonField<ChargeSlotRow[]>(unified?.charge_slots, []),
    subsidyAggs: parseJsonField<SubsidyAggRow[]>(unified?.subsidy_aggs, []),
    logFails: parseJsonField<LogAttemptFailRow[]>(unified?.log_fails, []),
    latestEvents,
  };
}

export type ChannelHealthStatus =
  "healthy" | "degraded" | "open" | "draining" | "disabled" | "auto_disabled";

export function resolveChannelStatus(input: {
  enabled: boolean;
  autoDisabledReason: string | null;
  override: ChannelRuntimeOverrideView | null;
  enabledKeys: number;
  healthyKeys: number;
  cooledKeys: number;
  attemptsTotal: number;
  completeRate: number | null;
}): ChannelHealthStatus {
  if (!input.enabled) return input.autoDisabledReason ? "auto_disabled" : "disabled";
  if (input.override?.forced_status === "DISABLED") return "disabled";
  if (input.override?.forced_status === "DRAINING") return "draining";
  if (input.enabledKeys > 0 && input.healthyKeys === 0) return "open";
  if (
    input.cooledKeys > 0 ||
    (input.attemptsTotal >= 5 && input.completeRate !== null && input.completeRate < 0.9)
  ) {
    return "degraded";
  }
  return "healthy";
}

export function summarizeChannelKeys(chKeys: readonly KeyDetailRow[], nowMs: number) {
  let enabled = 0;
  let healthy = 0;
  let cooled = 0;
  const details = chKeys.map((k) => {
    const cdMs = k.cooldown_until_ms ? Number(k.cooldown_until_ms) : 0;
    const cooldownRemainingMs = k.enabled && cdMs > nowMs ? cdMs - nowMs : 0;
    if (k.enabled) {
      enabled += 1;
      if (cooldownRemainingMs > 0) cooled += 1;
      else healthy += 1;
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
  return { summary: { total: chKeys.length, enabled, healthy, cooled }, details };
}
