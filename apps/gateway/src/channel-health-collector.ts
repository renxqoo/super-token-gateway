import { emptyTtftBuckets, ttftBucketIndex, type RequestFailureKind } from "@gateway/kernel";
import type {
  ChannelHealthEventInput,
  ChannelHealthMinuteRollupDelta,
  ChannelHealthStore,
} from "@gateway/ledger";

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
  subsidyLossAtoms?: bigint | undefined;
  nowMs?: number | undefined;
};

type MutableRollup = Omit<ChannelHealthMinuteRollupDelta, "subsidy_loss_atoms"> & {
  subsidy_loss_atoms_bigint: bigint;
};

const MAX_ROLLUP_KEYS = 4096;
const MAX_PENDING_EVENTS = 1024;

function truncateMinuteIso(nowMs: number): string {
  const minuteMs = Math.floor(nowMs / 60_000) * 60_000;
  return new Date(minuteMs).toISOString();
}

function emptyRollup(
  bucketMinute: string,
  nodeId: string,
  channelId: string,
  model: string,
): MutableRollup {
  return {
    bucket_minute: bucketMinute,
    node_id: nodeId,
    channel_id: channelId,
    model,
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
  let timer: ReturnType<typeof setInterval> | undefined;
  let flushing: Promise<void> | undefined;
  let closed = false;
  let droppedRollups = 0;
  let droppedEvents = 0;
  let flushFailures = 0;

  function recordAttemptOutcome(obs: ChannelAttemptHealthObservation): void {
    if (closed) return;
    const nowMs = obs.nowMs ?? Date.now();
    const iso = truncateMinuteIso(nowMs);
    const key = `${iso}\0${obs.channelId}\0${obs.model}`;
    let row = rollups.get(key);
    if (!row) {
      if (rollups.size >= MAX_ROLLUP_KEYS) {
        droppedRollups++;
        return;
      }
      row = emptyRollup(iso, nodeId, obs.channelId, obs.model);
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
        !(obs.subsidyLossAtoms && obs.subsidyLossAtoms > 0n));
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
    if (obs.subsidyLossAtoms && obs.subsidyLossAtoms > 0n) {
      row.subsidy_loss_atoms_bigint += obs.subsidyLossAtoms;
    }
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
  }

  function recordDelivery(
    model: string,
    delivery: {
      channelId: string;
      previousChannelId: string | undefined;
      subsidyLossAtoms: bigint;
    },
  ): void {
    const { channelId, previousChannelId, subsidyLossAtoms } = delivery;
    const failover = previousChannelId !== undefined && previousChannelId !== channelId;
    if (failover)
      recordAttemptOutcome({
        channelId: previousChannelId,
        model,
        success: false,
        failoverOut: true,
      });
    if (failover || subsidyLossAtoms > 0n)
      recordAttemptOutcome({
        channelId,
        model,
        success: false,
        failoverIn: failover,
        subsidyLossAtoms,
      });
  }

  function recordEvent(event: Omit<ChannelHealthEventInput, "node_id">): void {
    if (closed) return;
    if (pendingEvents.length >= MAX_PENDING_EVENTS) {
      const evict = pendingEvents.findIndex((pending) => pending.severity !== "critical");
      if (evict === -1) {
        if (event.severity !== "critical") {
          droppedEvents++;
          return;
        }
        pendingEvents.shift();
      } else {
        pendingEvents.splice(evict, 1);
      }
      droppedEvents++;
    }
    pendingEvents.push({
      ...event,
      node_id: nodeId,
    });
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
    recordDelivery,
    recordEvent,
    flush,
    start,
    drain,
    metrics,
  };
}

export type ChannelHealthCollector = ReturnType<typeof createChannelHealthCollector>;
