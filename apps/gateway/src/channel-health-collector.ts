import {
  emptyTtftBuckets,
  estimateTtftQuantileMs,
  ttftBucketIndex,
  type RequestFailureKind,
} from "@gateway/kernel";
import type {
  ChannelHealthEventInput,
  ChannelHealthMinuteRollupDelta,
  ChannelHealthStore,
} from "@gateway/ledger";

import type { CircuitTransition, SupplierFundingEvent } from "@gateway/runtime";

function mapTransitionToEvent(
  event: CircuitTransition,
): { event_type: string; severity: "info" | "warn" | "critical" } | null {
  if (event.track === "manual_reset") return { event_type: "MANUAL_RESET", severity: "info" };
  if (event.track === "auth_quarantine")
    return { event_type: "AUTH_QUARANTINE", severity: "critical" };
  if (event.track === "quota_quarantine")
    return { event_type: "QUOTA_QUARANTINE", severity: "critical" };
  if (event.track === "rate_limit") return { event_type: "RATE_LIMIT_COOLDOWN", severity: "warn" };
  if (event.track === "probe_recovered" || event.track === "execution_probe_recovered")
    return { event_type: "CIRCUIT_SLOW_START", severity: "info" };
  if (event.state === "OPEN") return { event_type: "CIRCUIT_OPEN", severity: "critical" };
  if (event.state === "CLOSED") return { event_type: "CIRCUIT_CLOSED", severity: "info" };
  return null;
}

export type ChannelAttemptHealthObservation = {
  channelId: string;
  model: string;
  success: boolean;
  completeDelivery?: boolean | undefined;
  failureKind?: RequestFailureKind | null | undefined;
  ttftMs?: number | null | undefined;
  generationMs?: number | undefined;
  outputTokens?: number | undefined;
  inputTokens?: number | undefined;
  cachedInputTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
  failoverOut?: boolean | undefined;
  failoverIn?: boolean | undefined;
  inPlaceCacheRetry?: boolean | undefined;
  ambiguousRetryBlocked?: boolean | undefined;
  marginGuardBlocked?: boolean | undefined;
  subsidyLoss?: { currency: string; atoms: bigint } | undefined;
  nowMs?: number | undefined;
};

type MutableRollup = Omit<ChannelHealthMinuteRollupDelta, "subsidy_loss_atoms"> & {
  subsidy_loss_atoms_bigint: bigint;
};

type RollingChannelBucket = {
  bucketMinuteMs: number;
  ttftBuckets: number[];
  inputTokens: number;
  cachedInputTokens: number;
};

const ROLLING_WINDOW_MS = 30 * 60_000;
const MAX_ROLLUP_KEYS = 4096;
const MAX_PENDING_EVENTS = 1024;
const MAX_ROLLING_CHANNELS = 1024;

function truncateMinuteIso(nowMs: number): { iso: string; minuteMs: number } {
  const minuteMs = Math.floor(nowMs / 60_000) * 60_000;
  return { iso: new Date(minuteMs).toISOString(), minuteMs };
}

function emptyRollup(
  bucketMinute: string,
  nodeId: string,
  channelId: string,
  model: string,
  subsidyCurrency: string,
): MutableRollup {
  return {
    bucket_minute: bucketMinute,
    node_id: nodeId,
    channel_id: channelId,
    model,
    subsidy_currency: subsidyCurrency,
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
    subsidy_loss_atoms_bigint: 0n,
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

function applyFailureKind(row: MutableRollup, kind: RequestFailureKind): void {
  switch (kind) {
    case "connect_error":
      row.connect_failures++;
      return;
    case "supplier_funding_failed":
      row.funding_failures++;
      return;
    case "upstream_quota_depleted":
      row.quota_depleted_failures++;
      return;
    case "auth_error":
      row.auth_failures++;
      return;
    case "rate_limited_429":
      row.rate_limit_failures++;
      return;
    case "channel_saturated":
      row.saturated_failures++;
      return;
    case "upstream_5xx":
      row.upstream_5xx_failures++;
      return;
    case "logical_stream_error":
      row.logical_stream_failures++;
      return;
    case "first_content_timeout":
      row.first_content_timeouts++;
      return;
    case "stream_interrupted":
      row.stream_interruptions++;
      return;
    case "client_error":
      row.client_errors++;
      return;
    case "client_aborted":
      row.client_aborts++;
      return;
    default:
      return;
  }
}

export function createChannelHealthCollector(options: {
  store: ChannelHealthStore | null;
  nodeId: string;
  flushIntervalMs?: number | undefined;
}) {
  const { store, nodeId } = options;
  const flushIntervalMs = options.flushIntervalMs ?? 15_000;
  const rollups = new Map<string, MutableRollup>();
  let pendingEvents: ChannelHealthEventInput[] = [];
  const rolling = new Map<string, RollingChannelBucket[]>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let flushing: Promise<void> | undefined;
  let closed = false;
  let droppedRollups = 0;
  let droppedEvents = 0;
  let flushFailures = 0;

  function pruneRollingBuckets(list: RollingChannelBucket[], nowMs: number): void {
    const cutoff = nowMs - ROLLING_WINDOW_MS;
    while (list.length > 0 && list[0]!.bucketMinuteMs < cutoff) {
      list.shift();
    }
  }

  function recordRolling(
    channelId: string,
    minuteMs: number,
    ttftMs: number | null | undefined,
    inputTokens: number,
    cachedInputTokens: number,
  ): void {
    let list = rolling.get(channelId);
    if (!list) {
      if (rolling.size >= MAX_ROLLING_CHANNELS) {
        const oldest = rolling.keys().next().value;
        if (oldest !== undefined) rolling.delete(oldest);
      }
      list = [];
      rolling.set(channelId, list);
    }
    pruneRollingBuckets(list, minuteMs);
    let bucket = list.at(-1);
    if (!bucket || bucket.bucketMinuteMs !== minuteMs) {
      bucket = {
        bucketMinuteMs: minuteMs,
        ttftBuckets: emptyTtftBuckets(),
        inputTokens: 0,
        cachedInputTokens: 0,
      };
      list.push(bucket);
    }
    if (ttftMs !== null && ttftMs !== undefined && Number.isFinite(ttftMs) && ttftMs >= 0) {
      const idx = ttftBucketIndex(ttftMs);
      bucket.ttftBuckets[idx] = (bucket.ttftBuckets[idx] ?? 0) + 1;
    }
    if (inputTokens > 0) bucket.inputTokens += inputTokens;
    if (cachedInputTokens > 0) bucket.cachedInputTokens += cachedInputTokens;
  }

  function recordAttemptOutcome(obs: ChannelAttemptHealthObservation): void {
    if (closed) return;
    const nowMs = obs.nowMs ?? Date.now();
    const { iso, minuteMs } = truncateMinuteIso(nowMs);
    const currency = obs.subsidyLoss?.currency ?? "";
    const key = `${iso}\0${obs.channelId}\0${obs.model}\0${currency}`;
    let row = rollups.get(key);
    if (!row) {
      if (rollups.size >= MAX_ROLLUP_KEYS) {
        droppedRollups++;
        return;
      }
      row = emptyRollup(iso, nodeId, obs.channelId, obs.model, currency);
      rollups.set(key, row);
    }

    const countsAsAttempt =
      obs.success ||
      obs.failureKind !== undefined ||
      (!obs.failoverOut &&
        !obs.failoverIn &&
        !obs.inPlaceCacheRetry &&
        !obs.ambiguousRetryBlocked &&
        !obs.marginGuardBlocked &&
        !obs.subsidyLoss);
    if (countsAsAttempt) {
      row.attempts_total++;
      if (obs.success) {
        row.success_total++;
        if (obs.completeDelivery !== false) row.complete_deliveries++;
      }
    }
    if (obs.failureKind) applyFailureKind(row, obs.failureKind);
    if (obs.failoverOut) row.failover_out_total++;
    if (obs.failoverIn) row.failover_in_success_total++;
    if (obs.inPlaceCacheRetry) row.in_place_cache_retries++;
    if (obs.ambiguousRetryBlocked) row.ambiguous_retry_blocked++;
    if (obs.marginGuardBlocked) row.margin_guard_blocked++;
    if (obs.subsidyLoss) row.subsidy_loss_atoms_bigint += obs.subsidyLoss.atoms;
    if (
      obs.ttftMs !== null &&
      obs.ttftMs !== undefined &&
      Number.isFinite(obs.ttftMs) &&
      obs.ttftMs >= 0
    ) {
      const rounded = Math.round(obs.ttftMs);
      row.ttft_sum_ms += rounded;
      row.ttft_count++;
      const idx = ttftBucketIndex(rounded);
      row.ttft_buckets[idx] = (row.ttft_buckets[idx] ?? 0) + 1;
    }
    if (obs.generationMs && Number.isFinite(obs.generationMs) && obs.generationMs > 0) {
      row.generation_ms_total += Math.max(1, Math.round(obs.generationMs));
    }
    const outputTokens =
      obs.outputTokens && Number.isFinite(obs.outputTokens) && obs.outputTokens > 0
        ? Math.floor(obs.outputTokens)
        : 0;
    const inputTokens =
      obs.inputTokens && Number.isFinite(obs.inputTokens) && obs.inputTokens > 0
        ? Math.floor(obs.inputTokens)
        : 0;
    const cachedInputTokens =
      obs.cachedInputTokens && Number.isFinite(obs.cachedInputTokens) && obs.cachedInputTokens > 0
        ? Math.floor(obs.cachedInputTokens)
        : 0;
    const cacheWriteTokens =
      obs.cacheWriteTokens && Number.isFinite(obs.cacheWriteTokens) && obs.cacheWriteTokens > 0
        ? Math.floor(obs.cacheWriteTokens)
        : 0;
    if (outputTokens > 0) row.output_tokens_total += outputTokens;
    if (inputTokens > 0) row.input_tokens_total += inputTokens;
    if (cachedInputTokens > 0) row.cached_input_tokens_total += cachedInputTokens;
    if (cacheWriteTokens > 0) row.cache_write_tokens_total += cacheWriteTokens;

    if (
      (obs.ttftMs !== null && obs.ttftMs !== undefined) ||
      inputTokens > 0 ||
      cachedInputTokens > 0 ||
      cacheWriteTokens > 0
    ) {
      recordRolling(
        obs.channelId,
        minuteMs,
        obs.ttftMs,
        inputTokens + cacheWriteTokens,
        cachedInputTokens,
      );
    }
  }

  function recordEvent(event: Omit<ChannelHealthEventInput, "node_id">): void {
    if (closed) return;
    if (pendingEvents.length >= MAX_PENDING_EVENTS) {
      pendingEvents.shift();
      droppedEvents++;
    }
    pendingEvents.push({
      ...event,
      occurred_at: event.occurred_at ?? new Date().toISOString(),
      node_id: nodeId,
    });
  }

  function recordCircuitTransition(event: CircuitTransition): void {
    const mapped = mapTransitionToEvent(event);
    if (mapped) {
      recordEvent({
        channel_id: event.channel_id,
        occurred_at: new Date(event.issued_at_ms).toISOString(),
        event_type: mapped.event_type,
        severity: mapped.severity,
        reason: event.reason ?? event.track ?? null,
        detail: {
          to_state: event.state,
          open_duration_ms: event.open_duration_ms,
          cooldown_duration_ms: event.cooldown_duration_ms,
          ...(event.slow_start_window_ms
            ? { slow_start_window_ms: event.slow_start_window_ms }
            : {}),
        },
      });
    }
  }

  function recordSupplierFunding(event: SupplierFundingEvent): void {
    const denied = event.kind === "denied";
    recordEvent({
      channel_id: denied ? event.channel_id : null,
      account_id: event.account_id,
      event_type: denied ? "FUNDING_COOLDOWN" : "FUNDING_CLEARED",
      severity: denied ? "critical" : "info",
      reason: denied ? "supplier_insufficient_balance" : "supplier_recharged",
      detail: {
        currency: event.currency,
        funding_revision: event.revision,
        ...(denied && {
          rejected_atoms: event.rejected_atoms,
          expires_at_epoch_ms: event.expires_at_epoch_ms,
        }),
      },
    });
  }

  function getP90TtftMs(channelId: string, nowMs = Date.now()): number | undefined {
    const list = rolling.get(channelId);
    if (!list || list.length === 0) return undefined;
    pruneRollingBuckets(list, nowMs);
    if (list.length === 0) return undefined;
    const combined = emptyTtftBuckets();
    let total = 0;
    for (const bucket of list) {
      for (let i = 0; i < combined.length; i++) {
        const count = bucket.ttftBuckets[i] ?? 0;
        combined[i] = (combined[i] ?? 0) + count;
        total += count;
      }
    }
    if (total < 3) return undefined;
    return estimateTtftQuantileMs(combined, 0.9) ?? undefined;
  }

  function getEffectiveCacheHitRatio(channelId: string, nowMs = Date.now()): number | undefined {
    const list = rolling.get(channelId);
    if (!list || list.length === 0) return undefined;
    pruneRollingBuckets(list, nowMs);
    let input = 0;
    let cached = 0;
    for (const bucket of list) {
      input += bucket.inputTokens;
      cached += bucket.cachedInputTokens;
    }
    if (input + cached < 4_000) return undefined;
    return Math.max(0, Math.min(1, cached / (input + cached)));
  }

  async function doFlush(): Promise<void> {
    if (!store) {
      rollups.clear();
      pendingEvents = [];
      return;
    }
    const rollupBatch: ChannelHealthMinuteRollupDelta[] = [...rollups.values()].map(
      ({ subsidy_loss_atoms_bigint, ...rest }) => ({
        ...rest,
        subsidy_loss_atoms: subsidy_loss_atoms_bigint.toString(),
      }),
    );
    rollups.clear();
    const eventBatch = pendingEvents;
    pendingEvents = [];
    if (rollupBatch.length === 0 && eventBatch.length === 0) return;
    try {
      if (rollupBatch.length > 0) await store.flushMinuteRollups(rollupBatch);
      if (eventBatch.length > 0) await store.recordEvents(eventBatch);
    } catch {
      flushFailures++;
    }
  }

  function flush(): Promise<void> {
    if (flushing) return flushing;
    flushing = doFlush().finally(() => {
      flushing = undefined;
    });
    return flushing;
  }

  function start(): void {
    if (timer || closed || flushIntervalMs <= 0) return;
    timer = setInterval(() => {
      void flush();
    }, flushIntervalMs);
    timer.unref();
  }

  async function drain(timeoutMs = 3_000): Promise<void> {
    closed = true;
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const drainAll = async () => {
      if (flushing) await flushing;
      if (rollups.size > 0 || pendingEvents.length > 0) await flush();
    };
    try {
      await Promise.race([
        drainAll(),
        new Promise<void>((resolve) => {
          timeoutHandle = setTimeout(resolve, timeoutMs);
          timeoutHandle.unref();
        }),
      ]);
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  function metrics(): string[] {
    return [
      `gateway_channel_health_dropped_rollups_total ${droppedRollups}`,
      `gateway_channel_health_dropped_events_total ${droppedEvents}`,
      `gateway_channel_health_flush_failures_total ${flushFailures}`,
    ];
  }

  return {
    recordAttemptOutcome,
    recordEvent,
    recordCircuitTransition,
    recordSupplierFunding,
    getP90TtftMs,
    getEffectiveCacheHitRatio,
    flush,
    start,
    drain,
    metrics,
  };
}

export type ChannelHealthCollector = ReturnType<typeof createChannelHealthCollector>;
