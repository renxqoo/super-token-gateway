import type { SQL } from "bun";
import {
  DomainError,
  emptyTtftBuckets,
  estimateTtftQuantileMs,
  mergeTtftBuckets,
  TTFT_BUCKET_COUNT,
} from "@gateway/kernel";
import { fastUuid } from "./funds.ts";
import {
  buildEmptyStatusTimeline,
  classifyHealthSlotStatus,
  queryChannelStatusTimelines,
  type ChannelHealthStatusSlot,
  type ChannelHealthStatusSlotState,
  type RouteHealthRollupTimeline,
} from "./channel-health-timeline.ts";
import type { ChannelRuntimeOverrideMode, ChannelRuntimeOverrideRecord } from "./types.ts";

export {
  buildEmptyStatusTimeline,
  classifyHealthSlotStatus,
  type ChannelHealthStatusSlot,
  type ChannelHealthStatusSlotState,
  type RouteHealthRollupTimeline,
};

export type ChannelHealthMinuteRollupDelta = {
  bucket_minute: string;
  node_id: string;
  channel_id: string;
  model: string;
  attempts_total: number;
  success_total: number;
  complete_deliveries: number;
  connect_failures: number;
  funding_failures: number;
  quota_depleted_failures: number;
  auth_failures: number;
  rate_limit_failures: number;
  saturated_failures: number;
  upstream_5xx_failures: number;
  logical_stream_failures: number;
  first_content_timeouts: number;
  stream_interruptions: number;
  client_errors: number;
  client_aborts: number;
  failover_out_total: number;
  failover_in_success_total: number;
  in_place_cache_retries: number;
  ambiguous_retry_blocked: number;
  margin_guard_blocked: number;
  subsidy_currency?: string | undefined;
  subsidy_loss_atoms: string;
  ttft_buckets: number[];
  ttft_sum_ms: number;
  ttft_count: number;
  output_tokens_total: number;
  generation_ms_total: number;
  input_tokens_total: number;
  cached_input_tokens_total: number;
  cache_write_tokens_total: number;
};

export type ChannelHealthEventInput = {
  id?: string | undefined;
  occurred_at?: string | undefined;
  node_id: string;
  channel_id?: string | null | undefined;
  account_id?: string | null | undefined;
  model?: string | null | undefined;
  event_type: string;
  severity: "info" | "warn" | "critical";
  reason?: string | null | undefined;
  detail?: Record<string, unknown> | undefined;
};

export type ChannelHealthEventRecord = {
  id: string;
  occurred_at: string;
  node_id: string;
  channel_id: string | null;
  account_id: string | null;
  model: string | null;
  event_type: string;
  severity: "info" | "warn" | "critical";
  reason: string | null;
  detail: Record<string, unknown>;
};

export type ChannelHealthWindow = "15m" | "1h" | "6h" | "24h" | "7d";

const WINDOW_MS: Record<ChannelHealthWindow, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "6h": 6 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
};

type RawRollupRow = {
  bucket_minute: Date;
  channel_id: string;
  attempts_total: string | number;
  success_total: string | number;
  complete_deliveries: string | number;
  connect_failures: string | number;
  funding_failures: string | number;
  quota_depleted_failures: string | number;
  auth_failures: string | number;
  rate_limit_failures: string | number;
  saturated_failures: string | number;
  upstream_5xx_failures: string | number;
  logical_stream_failures: string | number;
  first_content_timeouts: string | number;
  stream_interruptions: string | number;
  client_errors: string | number;
  client_aborts: string | number;
  failover_out_total: string | number;
  failover_in_success_total: string | number;
  in_place_cache_retries: string | number;
  ambiguous_retry_blocked: string | number;
  margin_guard_blocked: string | number;
  subsidy_currency: string;
  subsidy_loss_atoms: string;
  ttft_buckets: (string | number)[] | string | null;
  ttft_sum_ms: string | number;
  ttft_count: string | number;
  output_tokens_total: string | number;
  generation_ms_total: string | number;
  input_tokens_total: string | number;
  cached_input_tokens_total: string | number;
  cache_write_tokens_total: string | number;
};

type AggregateAccumulator = {
  attempts_total: number;
  success_total: number;
  complete_deliveries: number;
  connect_failures: number;
  funding_failures: number;
  quota_depleted_failures: number;
  auth_failures: number;
  rate_limit_failures: number;
  saturated_failures: number;
  upstream_5xx_failures: number;
  logical_stream_failures: number;
  first_content_timeouts: number;
  stream_interruptions: number;
  client_errors: number;
  client_aborts: number;
  failover_out_total: number;
  failover_in_success_total: number;
  in_place_cache_retries: number;
  ambiguous_retry_blocked: number;
  margin_guard_blocked: number;
  subsidy_loss_by_currency: Map<string, bigint>;
  ttft_buckets: number[];
  ttft_sum_ms: number;
  ttft_count: number;
  output_tokens_total: number;
  generation_ms_total: number;
  input_tokens_total: number;
  cached_input_tokens_total: number;
  cache_write_tokens_total: number;
};

function newAccumulator(): AggregateAccumulator {
  return {
    attempts_total: 0,
    success_total: 0,
    complete_deliveries: 0,
    connect_failures: 0,
    funding_failures: 0,
    quota_depleted_failures: 0,
    auth_failures: 0,
    rate_limit_failures: 0,
    saturated_failures: 0,
    upstream_5xx_failures: 0,
    logical_stream_failures: 0,
    first_content_timeouts: 0,
    stream_interruptions: 0,
    client_errors: 0,
    client_aborts: 0,
    failover_out_total: 0,
    failover_in_success_total: 0,
    in_place_cache_retries: 0,
    ambiguous_retry_blocked: 0,
    margin_guard_blocked: 0,
    subsidy_loss_by_currency: new Map(),
    ttft_buckets: emptyTtftBuckets(),
    ttft_sum_ms: 0,
    ttft_count: 0,
    output_tokens_total: 0,
    generation_ms_total: 0,
    input_tokens_total: 0,
    cached_input_tokens_total: 0,
    cache_write_tokens_total: 0,
  };
}

function parsePgBigintArray(raw: RawRollupRow["ttft_buckets"]): number[] {
  if (!raw) return emptyTtftBuckets();
  if (Array.isArray(raw)) {
    const out = emptyTtftBuckets();
    for (let i = 0; i < Math.min(raw.length, TTFT_BUCKET_COUNT); i++) {
      out[i] = Number(raw[i] ?? 0);
    }
    return out;
  }
  const trimmed = raw.replace(/^\{|\}$/g, "").trim();
  if (!trimmed) return emptyTtftBuckets();
  const parts = trimmed.split(",");
  const out = emptyTtftBuckets();
  for (let i = 0; i < Math.min(parts.length, TTFT_BUCKET_COUNT); i++) {
    out[i] = Number(parts[i] ?? 0);
  }
  return out;
}

function addRowToAccumulator(
  acc: AggregateAccumulator,
  row: Omit<RawRollupRow, "channel_id" | "bucket_minute">,
): void {
  acc.attempts_total += Number(row.attempts_total);
  acc.success_total += Number(row.success_total);
  acc.complete_deliveries += Number(row.complete_deliveries);
  acc.connect_failures += Number(row.connect_failures);
  acc.funding_failures += Number(row.funding_failures);
  acc.quota_depleted_failures += Number(row.quota_depleted_failures);
  acc.auth_failures += Number(row.auth_failures);
  acc.rate_limit_failures += Number(row.rate_limit_failures);
  acc.saturated_failures += Number(row.saturated_failures);
  acc.upstream_5xx_failures += Number(row.upstream_5xx_failures);
  acc.logical_stream_failures += Number(row.logical_stream_failures);
  acc.first_content_timeouts += Number(row.first_content_timeouts);
  acc.stream_interruptions += Number(row.stream_interruptions);
  acc.client_errors += Number(row.client_errors);
  acc.client_aborts += Number(row.client_aborts);
  acc.failover_out_total += Number(row.failover_out_total);
  acc.failover_in_success_total += Number(row.failover_in_success_total);
  acc.in_place_cache_retries += Number(row.in_place_cache_retries);
  acc.ambiguous_retry_blocked += Number(row.ambiguous_retry_blocked);
  acc.margin_guard_blocked += Number(row.margin_guard_blocked);
  if (row.subsidy_currency) {
    const existing = acc.subsidy_loss_by_currency.get(row.subsidy_currency) ?? 0n;
    acc.subsidy_loss_by_currency.set(
      row.subsidy_currency,
      existing + BigInt(row.subsidy_loss_atoms),
    );
  }
  acc.ttft_buckets = mergeTtftBuckets(acc.ttft_buckets, parsePgBigintArray(row.ttft_buckets));
  acc.ttft_sum_ms += Number(row.ttft_sum_ms);
  acc.ttft_count += Number(row.ttft_count);
  acc.output_tokens_total += Number(row.output_tokens_total);
  acc.generation_ms_total += Number(row.generation_ms_total);
  acc.input_tokens_total += Number(row.input_tokens_total);
  acc.cached_input_tokens_total += Number(row.cached_input_tokens_total);
  acc.cache_write_tokens_total += Number(row.cache_write_tokens_total);
}

function finalizeMetrics(acc: AggregateAccumulator) {
  const channelFailures =
    acc.connect_failures +
    acc.funding_failures +
    acc.quota_depleted_failures +
    acc.auth_failures +
    acc.rate_limit_failures +
    acc.saturated_failures +
    acc.upstream_5xx_failures +
    acc.logical_stream_failures +
    acc.first_content_timeouts +
    acc.stream_interruptions;
  const totalEvaluated = acc.attempts_total;
  const completeRate = totalEvaluated > 0 ? acc.complete_deliveries / totalEvaluated : null;
  const successRate = totalEvaluated > 0 ? acc.success_total / totalEvaluated : null;
  const errorRate = totalEvaluated > 0 ? channelFailures / totalEvaluated : null;
  const rateLimitRate = totalEvaluated > 0 ? acc.rate_limit_failures / totalEvaluated : null;
  const p50TtftMs = estimateTtftQuantileMs(acc.ttft_buckets, 0.5);
  const p95TtftMs = estimateTtftQuantileMs(acc.ttft_buckets, 0.95);
  const avgTtftMs = acc.ttft_count > 0 ? Math.round(acc.ttft_sum_ms / acc.ttft_count) : null;
  const avgTps =
    acc.generation_ms_total > 0 && acc.output_tokens_total > 0
      ? Number(((acc.output_tokens_total * 1000) / acc.generation_ms_total).toFixed(2))
      : null;
  const totalInputDenominator =
    acc.input_tokens_total + acc.cached_input_tokens_total + acc.cache_write_tokens_total;
  const cacheHitRate =
    totalInputDenominator > 0 ? acc.cached_input_tokens_total / totalInputDenominator : null;
  return {
    attempts_total: acc.attempts_total,
    success_total: acc.success_total,
    complete_deliveries: acc.complete_deliveries,
    channel_failures_total: channelFailures,
    complete_rate: completeRate,
    success_rate: successRate,
    error_rate: errorRate,
    rate_limit_rate: rateLimitRate,
    p50_ttft_ms: p50TtftMs,
    p95_ttft_ms: p95TtftMs,
    avg_ttft_ms: avgTtftMs,
    avg_tps: avgTps,
    cache_hit_rate: cacheHitRate,
    failures: {
      connect_error: acc.connect_failures,
      supplier_funding_failed: acc.funding_failures,
      upstream_quota_depleted: acc.quota_depleted_failures,
      auth_error: acc.auth_failures,
      rate_limited_429: acc.rate_limit_failures,
      channel_saturated: acc.saturated_failures,
      upstream_5xx: acc.upstream_5xx_failures,
      logical_stream_error: acc.logical_stream_failures,
      first_content_timeout: acc.first_content_timeouts,
      stream_interrupted: acc.stream_interruptions,
      client_error: acc.client_errors,
      client_aborted: acc.client_aborts,
    },
    failover_out_total: acc.failover_out_total,
    failover_in_success_total: acc.failover_in_success_total,
    in_place_cache_retries: acc.in_place_cache_retries,
    ambiguous_retry_blocked: acc.ambiguous_retry_blocked,
    margin_guard_blocked: acc.margin_guard_blocked,
    subsidy_loss_by_currency: Object.fromEntries(
      [...acc.subsidy_loss_by_currency].map(([currency, atoms]) => [currency, atoms.toString()]),
    ),
    input_tokens_total: acc.input_tokens_total,
    cached_input_tokens_total: acc.cached_input_tokens_total,
    cache_write_tokens_total: acc.cache_write_tokens_total,
    output_tokens_total: acc.output_tokens_total,
  };
}

export function createChannelHealthStore(db: SQL) {
  const rollupTotals = () => db`
          sum(attempts_total) AS attempts_total,
          sum(success_total) AS success_total,
          sum(complete_deliveries) AS complete_deliveries,
          sum(connect_failures) AS connect_failures,
          sum(funding_failures) AS funding_failures,
          sum(quota_depleted_failures) AS quota_depleted_failures,
          sum(auth_failures) AS auth_failures,
          sum(rate_limit_failures) AS rate_limit_failures,
          sum(saturated_failures) AS saturated_failures,
          sum(upstream_5xx_failures) AS upstream_5xx_failures,
          sum(logical_stream_failures) AS logical_stream_failures,
          sum(first_content_timeouts) AS first_content_timeouts,
          sum(stream_interruptions) AS stream_interruptions,
          sum(client_errors) AS client_errors,
          sum(client_aborts) AS client_aborts,
          sum(failover_out_total) AS failover_out_total,
          sum(failover_in_success_total) AS failover_in_success_total,
          sum(in_place_cache_retries) AS in_place_cache_retries,
          sum(ambiguous_retry_blocked) AS ambiguous_retry_blocked,
          sum(margin_guard_blocked) AS margin_guard_blocked,
          sum(subsidy_loss_atoms)::text AS subsidy_loss_atoms,
          sum(ttft_sum_ms) AS ttft_sum_ms,
          sum(ttft_count) AS ttft_count,
          sum(output_tokens_total) AS output_tokens_total,
          sum(generation_ms_total) AS generation_ms_total,
          sum(input_tokens_total) AS input_tokens_total,
          sum(cached_input_tokens_total) AS cached_input_tokens_total,
          sum(cache_write_tokens_total) AS cache_write_tokens_total,
          ARRAY[
            sum(ttft_buckets[1]),
            sum(ttft_buckets[2]),
            sum(ttft_buckets[3]),
            sum(ttft_buckets[4]),
            sum(ttft_buckets[5]),
            sum(ttft_buckets[6]),
            sum(ttft_buckets[7]),
            sum(ttft_buckets[8]),
            sum(ttft_buckets[9]),
            sum(ttft_buckets[10]),
            sum(ttft_buckets[11]),
            sum(ttft_buckets[12]),
            sum(ttft_buckets[13]),
            sum(ttft_buckets[14])
          ]::text AS ttft_buckets
  `;
  return {
    async flushMinuteRollups(rows: readonly ChannelHealthMinuteRollupDelta[]): Promise<void> {
      if (rows.length === 0) return;
      const normalized = rows.map((row) => ({
        ...row,
        ttft_buckets:
          row.ttft_buckets.length === TTFT_BUCKET_COUNT ? row.ttft_buckets : emptyTtftBuckets(),
      }));
      await db.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = '1s'`;
        await tx`
          INSERT INTO public.channel_health_minute_rollups (
            bucket_minute, node_id, channel_id, model, subsidy_currency,
            attempts_total, success_total, complete_deliveries,
            connect_failures, funding_failures, quota_depleted_failures, auth_failures,
            rate_limit_failures, saturated_failures, upstream_5xx_failures,
            logical_stream_failures, first_content_timeouts, stream_interruptions,
            client_errors, client_aborts,
            failover_out_total, failover_in_success_total, in_place_cache_retries,
            ambiguous_retry_blocked, margin_guard_blocked, subsidy_loss_atoms,
            ttft_buckets, ttft_sum_ms, ttft_count,
            output_tokens_total, generation_ms_total,
            input_tokens_total, cached_input_tokens_total, cache_write_tokens_total,
            updated_at
          )
          SELECT
            r.bucket_minute, r.node_id, r.channel_id, r.model, COALESCE(r.subsidy_currency, ''),
            r.attempts_total, r.success_total, r.complete_deliveries,
            r.connect_failures, r.funding_failures, r.quota_depleted_failures, r.auth_failures,
            r.rate_limit_failures, r.saturated_failures, r.upstream_5xx_failures,
            r.logical_stream_failures, r.first_content_timeouts, r.stream_interruptions,
            r.client_errors, r.client_aborts,
            r.failover_out_total, r.failover_in_success_total, r.in_place_cache_retries,
            r.ambiguous_retry_blocked, r.margin_guard_blocked, r.subsidy_loss_atoms,
            ARRAY(SELECT (v)::bigint FROM jsonb_array_elements_text(r.ttft_buckets) AS v),
            r.ttft_sum_ms, r.ttft_count,
            r.output_tokens_total, r.generation_ms_total,
            r.input_tokens_total, r.cached_input_tokens_total, r.cache_write_tokens_total,
            now()
          FROM jsonb_to_recordset(${JSON.stringify(normalized)}::text::jsonb) AS r(
            bucket_minute timestamptz,
            node_id text,
            channel_id uuid,
            model text,
            subsidy_currency text,
            attempts_total bigint,
            success_total bigint,
            complete_deliveries bigint,
            connect_failures bigint,
            funding_failures bigint,
            quota_depleted_failures bigint,
            auth_failures bigint,
            rate_limit_failures bigint,
            saturated_failures bigint,
            upstream_5xx_failures bigint,
            logical_stream_failures bigint,
            first_content_timeouts bigint,
            stream_interruptions bigint,
            client_errors bigint,
            client_aborts bigint,
            failover_out_total bigint,
            failover_in_success_total bigint,
            in_place_cache_retries bigint,
            ambiguous_retry_blocked bigint,
            margin_guard_blocked bigint,
            subsidy_loss_atoms numeric,
            ttft_buckets jsonb,
            ttft_sum_ms bigint,
            ttft_count bigint,
            output_tokens_total bigint,
            generation_ms_total bigint,
            input_tokens_total bigint,
            cached_input_tokens_total bigint,
            cache_write_tokens_total bigint
          )
          ON CONFLICT (bucket_minute, node_id, channel_id, model, subsidy_currency) DO UPDATE SET
            attempts_total = public.channel_health_minute_rollups.attempts_total + EXCLUDED.attempts_total,
            success_total = public.channel_health_minute_rollups.success_total + EXCLUDED.success_total,
            complete_deliveries = public.channel_health_minute_rollups.complete_deliveries + EXCLUDED.complete_deliveries,
            connect_failures = public.channel_health_minute_rollups.connect_failures + EXCLUDED.connect_failures,
            funding_failures = public.channel_health_minute_rollups.funding_failures + EXCLUDED.funding_failures,
            quota_depleted_failures = public.channel_health_minute_rollups.quota_depleted_failures + EXCLUDED.quota_depleted_failures,
            auth_failures = public.channel_health_minute_rollups.auth_failures + EXCLUDED.auth_failures,
            rate_limit_failures = public.channel_health_minute_rollups.rate_limit_failures + EXCLUDED.rate_limit_failures,
            saturated_failures = public.channel_health_minute_rollups.saturated_failures + EXCLUDED.saturated_failures,
            upstream_5xx_failures = public.channel_health_minute_rollups.upstream_5xx_failures + EXCLUDED.upstream_5xx_failures,
            logical_stream_failures = public.channel_health_minute_rollups.logical_stream_failures + EXCLUDED.logical_stream_failures,
            first_content_timeouts = public.channel_health_minute_rollups.first_content_timeouts + EXCLUDED.first_content_timeouts,
            stream_interruptions = public.channel_health_minute_rollups.stream_interruptions + EXCLUDED.stream_interruptions,
            client_errors = public.channel_health_minute_rollups.client_errors + EXCLUDED.client_errors,
            client_aborts = public.channel_health_minute_rollups.client_aborts + EXCLUDED.client_aborts,
            failover_out_total = public.channel_health_minute_rollups.failover_out_total + EXCLUDED.failover_out_total,
            failover_in_success_total = public.channel_health_minute_rollups.failover_in_success_total + EXCLUDED.failover_in_success_total,
            in_place_cache_retries = public.channel_health_minute_rollups.in_place_cache_retries + EXCLUDED.in_place_cache_retries,
            ambiguous_retry_blocked = public.channel_health_minute_rollups.ambiguous_retry_blocked + EXCLUDED.ambiguous_retry_blocked,
            margin_guard_blocked = public.channel_health_minute_rollups.margin_guard_blocked + EXCLUDED.margin_guard_blocked,
            subsidy_loss_atoms = public.channel_health_minute_rollups.subsidy_loss_atoms + EXCLUDED.subsidy_loss_atoms,
            ttft_buckets = ARRAY(
              SELECT COALESCE(public.channel_health_minute_rollups.ttft_buckets[i], 0)
                   + COALESCE(EXCLUDED.ttft_buckets[i], 0)
              FROM generate_series(1, 14) AS i
            ),
            ttft_sum_ms = public.channel_health_minute_rollups.ttft_sum_ms + EXCLUDED.ttft_sum_ms,
            ttft_count = public.channel_health_minute_rollups.ttft_count + EXCLUDED.ttft_count,
            output_tokens_total = public.channel_health_minute_rollups.output_tokens_total + EXCLUDED.output_tokens_total,
            generation_ms_total = public.channel_health_minute_rollups.generation_ms_total + EXCLUDED.generation_ms_total,
            input_tokens_total = public.channel_health_minute_rollups.input_tokens_total + EXCLUDED.input_tokens_total,
            cached_input_tokens_total = public.channel_health_minute_rollups.cached_input_tokens_total + EXCLUDED.cached_input_tokens_total,
            cache_write_tokens_total = public.channel_health_minute_rollups.cache_write_tokens_total + EXCLUDED.cache_write_tokens_total,
            updated_at = now()
        `;
      });
    },

    async recordEvents(events: readonly ChannelHealthEventInput[]): Promise<void> {
      if (events.length === 0) return;
      const normalized = events.map((ev) => ({
        id: ev.id ?? fastUuid(),
        occurred_at: ev.occurred_at ?? new Date().toISOString(),
        node_id: ev.node_id,
        channel_id: ev.channel_id ?? null,
        account_id: ev.account_id ?? null,
        model: ev.model ?? null,
        event_type: ev.event_type,
        severity: ev.severity,
        reason: ev.reason ?? null,
        detail: ev.detail ?? {},
      }));
      await db.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = '1s'`;
        await tx`
          INSERT INTO public.channel_health_events
            (id, occurred_at, node_id, channel_id, account_id, model, event_type, severity, reason, detail)
          SELECT id, occurred_at, node_id, channel_id, account_id, model, event_type, severity, reason, detail
          FROM jsonb_to_recordset(${JSON.stringify(normalized)}::text::jsonb) AS r(
            id uuid,
            occurred_at timestamptz,
            node_id text,
            channel_id uuid,
            account_id uuid,
            model text,
            event_type text,
            severity text,
            reason text,
            detail jsonb
          )
          ON CONFLICT (id) DO NOTHING
        `;
      });
    },

    async querySummary(query: {
      window: ChannelHealthWindow;
      channel_id?: string | undefined;
      model?: string | undefined;
      node_id?: string | undefined;
    }) {
      const nowMs = Date.now();
      const since = new Date(nowMs - WINDOW_MS[query.window]).toISOString();
      const [rows, timelines] = await Promise.all([
        db<Omit<RawRollupRow, "bucket_minute">[]>`
          SELECT channel_id, subsidy_currency, ${rollupTotals()}
          FROM public.channel_health_minute_rollups
          WHERE bucket_minute >= ${since}::timestamptz
            AND (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid)
            AND (${query.model ?? null}::text IS NULL OR model = ${query.model ?? null})
            AND (${query.node_id ?? null}::text IS NULL OR node_id = ${query.node_id ?? null})
          GROUP BY channel_id, subsidy_currency
        `,
        queryChannelStatusTimelines(db, query, nowMs),
      ]);
      const overall = newAccumulator();
      const byChannel = new Map<string, AggregateAccumulator>();
      for (const row of rows) {
        addRowToAccumulator(overall, row);
        let acc = byChannel.get(row.channel_id);
        if (!acc) {
          acc = newAccumulator();
          byChannel.set(row.channel_id, acc);
        }
        addRowToAccumulator(acc, row);
      }
      return {
        window: query.window,
        since,
        timeline_now_ms: nowMs,
        overall: finalizeMetrics(overall),
        channels: [...byChannel.entries()].map(([channel_id, acc]) => ({
          channel_id,
          ...finalizeMetrics(acc),
          timeline:
            timelines.byChannel.get(channel_id) ?? buildEmptyStatusTimeline(query.window, nowMs),
        })),
        routes: [...timelines.byRoute.values()],
      };
    },

    async queryTimeseries(query: {
      from?: string | undefined;
      to?: string | undefined;
      window?: ChannelHealthWindow | undefined;
      granularity: "minute" | "hour";
      channel_id?: string | undefined;
      model?: string | undefined;
      node_id?: string | undefined;
    }) {
      const to = query.to ?? new Date().toISOString();
      const toMs = Date.parse(to);
      const from = query.from ?? new Date(toMs - WINDOW_MS[query.window ?? "1h"]).toISOString();
      const fromMs = Date.parse(from);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
        throw new DomainError("validation_error", "from must be less than or equal to to");
      }
      if (toMs - fromMs > 31 * 86_400_000) {
        throw new DomainError("validation_error", "Timeseries query range must not exceed 31 days");
      }
      const rows = await db<Omit<RawRollupRow, "channel_id">[]>`
        SELECT date_trunc(${query.granularity}, bucket_minute, 'UTC') AS bucket_minute, subsidy_currency,
          ${rollupTotals()}
        FROM public.channel_health_minute_rollups
        WHERE bucket_minute >= ${from}::timestamptz
          AND bucket_minute <= ${to}::timestamptz
          AND (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid)
          AND (${query.model ?? null}::text IS NULL OR model = ${query.model ?? null})
          AND (${query.node_id ?? null}::text IS NULL OR node_id = ${query.node_id ?? null})
        GROUP BY 1, 2
        ORDER BY 1
      `;
      const buckets = new Map<string, AggregateAccumulator>();
      for (const row of rows) {
        const bucket = new Date(row.bucket_minute).toISOString();
        const acc = buckets.get(bucket) ?? newAccumulator();
        addRowToAccumulator(acc, row);
        buckets.set(bucket, acc);
      }
      return {
        from,
        to,
        granularity: query.granularity,
        items: [...buckets].map(([bucket, acc]) => ({ bucket, ...finalizeMetrics(acc) })),
      };
    },

    async listEvents(query: {
      limit: number;
      channel_id?: string | undefined;
      funding_account_id?: string | undefined;
      event_type?: string | undefined;
      severity?: string | undefined;
      before_occurred_at?: string | undefined;
      before_id?: string | undefined;
    }) {
      const rows = await db<
        (Omit<ChannelHealthEventRecord, "occurred_at"> & { occurred_at: Date })[]
      >`
        SELECT id, occurred_at, node_id, channel_id, account_id, model,
               event_type, severity, reason, detail
        FROM public.channel_health_events
        WHERE (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid
          OR (account_id = ${query.funding_account_id ?? null}::uuid AND event_type IN ('FUNDING_COOLDOWN', 'FUNDING_CLEARED')))
          AND (${query.event_type ?? null}::text IS NULL OR event_type = ${query.event_type ?? null})
          AND (${query.severity ?? null}::text IS NULL OR severity = ${query.severity ?? null})
          AND (${query.before_occurred_at ?? null}::timestamptz IS NULL
            OR (occurred_at, id) < (${query.before_occurred_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid))
        ORDER BY occurred_at DESC, id DESC
        LIMIT ${query.limit + 1}
      `;
      const hasMore = rows.length > query.limit;
      if (hasMore) rows.pop();
      const items: ChannelHealthEventRecord[] = rows.map((row) => ({
        ...row,
        occurred_at:
          row.occurred_at instanceof Date ? row.occurred_at.toISOString() : String(row.occurred_at),
      }));
      const tail = items.at(-1);
      return {
        items,
        next_cursor:
          hasMore && tail ? { before_occurred_at: tail.occurred_at, before_id: tail.id } : null,
      };
    },

    async pruneExpired(retentionDays = 30) {
      const cutoff = new Date(Date.now() - Math.max(1, retentionDays) * 86_400_000).toISOString();
      const [rollupResult] = await db<{ count: string }[]>`
        WITH deleted AS (
          DELETE FROM public.channel_health_minute_rollups
          WHERE bucket_minute < ${cutoff}::timestamptz
          RETURNING 1
        )
        SELECT count(*)::text AS count FROM deleted
      `;
      const [eventResult] = await db<{ count: string }[]>`
        WITH deleted AS (
          DELETE FROM public.channel_health_events
          WHERE occurred_at < ${cutoff}::timestamptz
          RETURNING 1
        )
        SELECT count(*)::text AS count FROM deleted
      `;
      return {
        deleted_rollups: Number(rollupResult?.count ?? 0),
        deleted_events: Number(eventResult?.count ?? 0),
      };
    },
  };
}

export type ChannelHealthStore = ReturnType<typeof createChannelHealthStore>;

export function createChannelRuntimeOverrideRepository(db: SQL) {
  return {
    async list(): Promise<ChannelRuntimeOverrideRecord[]> {
      const rows = await db<
        {
          channel_id: string;
          mode: ChannelRuntimeOverrideMode;
          weight_factor: string;
          reason: string | null;
          expires_at: Date | null;
          updated_by: string | null;
          updated_at: Date;
        }[]
      >`
        SELECT channel_id, mode, weight_factor::text, reason, expires_at, updated_by, updated_at
        FROM public.channel_runtime_overrides
        ORDER BY updated_at DESC
      `;
      return rows.map((r) => ({
        channel_id: r.channel_id,
        mode: r.mode,
        weight_factor: Number(r.weight_factor),
        reason: r.reason ?? null,
        expires_at: r.expires_at ? r.expires_at.toISOString() : null,
        updated_by: r.updated_by ?? null,
        updated_at: r.updated_at.toISOString(),
      }));
    },

    async upsert(input: {
      channel_id: string;
      mode: ChannelRuntimeOverrideMode;
      weight_factor?: number | undefined;
      reason?: string | null | undefined;
      expires_at?: string | null | undefined;
      updated_by?: string | null | undefined;
    }): Promise<{ override: ChannelRuntimeOverrideRecord; config_epoch: number }> {
      return db.begin(async (tx) => {
        const [channel] = await tx<{ id: string }[]>`
          SELECT id FROM public.channels WHERE id = ${input.channel_id}::uuid
        `;
        if (!channel) {
          throw new DomainError("not_found", "Channel not found");
        }
        const weightFactor = input.mode === "DEWEIGHTED" ? (input.weight_factor ?? 0.1) : 1;
        const [saved] = await tx<
          {
            channel_id: string;
            mode: ChannelRuntimeOverrideMode;
            weight_factor: string;
            reason: string | null;
            expires_at: Date | null;
            updated_by: string | null;
            updated_at: Date;
          }[]
        >`
          INSERT INTO public.channel_runtime_overrides
            (channel_id, mode, weight_factor, reason, expires_at, updated_by, updated_at)
          VALUES (
            ${input.channel_id}::uuid,
            ${input.mode},
            ${weightFactor},
            ${input.reason ?? null},
            ${input.expires_at ?? null}::timestamptz,
            ${input.updated_by ?? null},
            now()
          )
          ON CONFLICT (channel_id) DO UPDATE SET
            mode = EXCLUDED.mode,
            weight_factor = EXCLUDED.weight_factor,
            reason = EXCLUDED.reason,
            expires_at = EXCLUDED.expires_at,
            updated_by = EXCLUDED.updated_by,
            updated_at = now()
          RETURNING channel_id, mode, weight_factor::text, reason, expires_at, updated_by, updated_at
        `;
        const [epochRow] = await tx<{ version: number }[]>`
          UPDATE public.config_epoch SET version = version + 1, updated_at = now()
          WHERE id = 1
          RETURNING version
        `;
        return {
          override: {
            channel_id: saved!.channel_id,
            mode: saved!.mode,
            weight_factor: Number(saved!.weight_factor),
            reason: saved!.reason ?? null,
            expires_at: saved!.expires_at ? saved!.expires_at.toISOString() : null,
            updated_by: saved!.updated_by ?? null,
            updated_at: saved!.updated_at.toISOString(),
          },
          config_epoch: Number(epochRow?.version ?? 0),
        };
      });
    },
  };
}
