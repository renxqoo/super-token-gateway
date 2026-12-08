import {
  emptyTtftBuckets,
  estimateTtftQuantileMs,
  mergeTtftBuckets,
  ttftBucketIndex,
} from "@gateway/kernel";

const bucketMs = 10_000;
const bucketCount = 6;
const minAttempts = 12;

type Bucket = {
  attempts: number;
  complete: number;
  timed: number;
  onTime: number;
  outputs: number;
  outputTokens: number;
  ttftBuckets?: number[];
};

type Summary = Bucket & { latestEpoch: number };

type Series = {
  buckets: Map<number, Bucket>;
  summary?: Summary;
  targetMs?: number;
  healthTier?: number;
  latencyTier?: number;
};

const healthWeights = [1, 0.7, 0.4, 0.2] as const;
const latencyWeights = [1, 0.7, 0.4] as const;

function advanceTier(current: number | undefined, target: number): number {
  if (current === undefined || current === target) return target;
  return current + Math.sign(target - current);
}

export function routingLatencySample(
  elapsedMs: number,
  localWaitMs: number,
  headersMs: number,
  targetMs: number,
): boolean | undefined {
  if (elapsedMs <= targetMs) return true;
  if (Math.max(headersMs, elapsedMs - localWaitMs) > targetMs) return false;
  return undefined;
}

function refreshSeries(series: Series, epoch: number) {
  const summary: Summary = {
    latestEpoch: -1,
    attempts: 0,
    complete: 0,
    timed: 0,
    onTime: 0,
    outputs: 0,
    outputTokens: 0,
  };
  let mergedTtft: number[] | undefined;
  for (const [start, bucket] of series.buckets) {
    if (start <= epoch - bucketCount) {
      series.buckets.delete(start);
      continue;
    }
    summary.latestEpoch = Math.max(summary.latestEpoch, start);
    summary.attempts += bucket.attempts;
    summary.complete += bucket.complete;
    summary.timed += bucket.timed;
    summary.onTime += bucket.onTime;
    summary.outputs += bucket.outputs;
    summary.outputTokens += bucket.outputTokens;
    if (bucket.ttftBuckets) {
      mergedTtft = mergeTtftBuckets(mergedTtft ?? emptyTtftBuckets(), bucket.ttftBuckets);
    }
  }
  if (mergedTtft) summary.ttftBuckets = mergedTtft;
  series.summary = summary;
  if (summary.attempts < minAttempts) {
    delete series.healthTier;
    delete series.latencyTier;
    return;
  }
  const completeRate = summary.complete / summary.attempts;
  const onTimeRate = summary.timed >= 4 ? summary.onTime / summary.timed : 1;
  let targetLatencyTier = onTimeRate >= 0.95 ? 0 : onTimeRate >= 0.8 ? 1 : 2;
  if (mergedTtft && summary.timed >= 8 && series.targetMs !== undefined && series.targetMs > 0) {
    const p95 = estimateTtftQuantileMs(mergedTtft, 0.95);
    const p99 = estimateTtftQuantileMs(mergedTtft, 0.99);
    if (p95 !== null && p95 > series.targetMs * 4) {
      targetLatencyTier = Math.max(targetLatencyTier, 2);
    } else if (
      (p95 !== null && p95 > series.targetMs * 2) ||
      (p99 !== null && p99 > series.targetMs * 8)
    ) {
      targetLatencyTier = Math.max(targetLatencyTier, 1);
    }
  }
  series.healthTier = advanceTier(
    series.healthTier,
    completeRate >= 0.98 ? 0 : completeRate >= 0.9 ? 1 : completeRate >= 0.75 ? 2 : 3,
  );
  series.latencyTier = advanceTier(series.latencyTier, targetLatencyTier);
}

function writableBucket(
  map: Map<string, Series>,
  key: string,
  epoch: number,
  limit: number,
): { series: Series; bucket: Bucket } {
  let series = map.get(key);
  if (series) map.delete(key);
  else {
    if (map.size === limit) map.delete(map.keys().next().value!);
    series = { buckets: new Map() };
  }
  map.set(key, series);
  let bucket = series.buckets.get(epoch);
  if (!bucket) {
    for (const start of series.buckets.keys()) {
      if (start <= epoch - bucketCount) series.buckets.delete(start);
    }
    bucket = { attempts: 0, complete: 0, timed: 0, onTime: 0, outputs: 0, outputTokens: 0 };
    series.buckets.set(epoch, bucket);
  }
  return { series, bucket };
}

export class AdaptiveRoutingStats {
  private readonly routes = new Map<string, Series>();
  private readonly channels = new Map<string, Series>();
  private readonly models = new Map<string, Series>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(private readonly now = () => performance.now()) {}

  observeChannel(channelId: string, complete: boolean): void {
    if (this.closed) return;
    const epoch = this.epoch();
    const { series, bucket } = writableBucket(this.channels, channelId, epoch, 512);
    bucket.attempts++;
    if (complete) bucket.complete++;
    if (series.summary === undefined || bucket.attempts >= minAttempts || series.buckets.size > 1) {
      refreshSeries(series, epoch);
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.refresh(), 1000);
      this.timer.unref();
    }
  }

  channelCompleteRate60s(channelId: string): { rate: number; attempts: number } | undefined {
    const series = this.channels.get(channelId);
    if (!series) return undefined;
    const epoch = this.epoch();
    if (!series.summary || series.summary.latestEpoch <= epoch - bucketCount) {
      refreshSeries(series, epoch);
    }
    const summary = series.summary;
    if (!summary || summary.attempts === 0 || summary.latestEpoch <= epoch - bucketCount) {
      return undefined;
    }
    return {
      rate: summary.complete / summary.attempts,
      attempts: summary.attempts,
    };
  }

  observe(input: {
    routeKey: string;
    modelKey: string;
    complete: boolean;
    onTime?: boolean;
    latencyMs?: number;
    targetMs?: number;
    outputTokens?: number;
  }) {
    if (this.closed) return;
    const epoch = this.epoch();
    const { series, bucket } = writableBucket(this.routes, input.routeKey, epoch, 256);
    if (input.targetMs !== undefined && input.targetMs > 0) series.targetMs = input.targetMs;
    bucket.attempts++;
    if (input.complete) bucket.complete++;
    if (input.onTime !== undefined) {
      bucket.timed++;
      if (input.onTime) bucket.onTime++;
    }
    if (input.latencyMs !== undefined && Number.isFinite(input.latencyMs) && input.latencyMs > 0) {
      bucket.ttftBuckets ??= emptyTtftBuckets();
      const idx = ttftBucketIndex(input.latencyMs);
      bucket.ttftBuckets[idx] = (bucket.ttftBuckets[idx] ?? 0) + 1;
    }
    if (
      (series.healthTier === undefined &&
        (bucket.attempts >= minAttempts || series.buckets.size > 1)) ||
      (series.summary !== undefined && series.summary.latestEpoch < epoch)
    )
      refreshSeries(series, epoch);

    if (input.complete && input.outputTokens !== undefined) {
      const output = writableBucket(this.models, input.modelKey, epoch, 32);
      output.bucket.outputs++;
      output.bucket.outputTokens += input.outputTokens;
      if (!output.series.summary?.outputs) refreshSeries(output.series, epoch);
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.refresh(), 1000);
      this.timer.unref();
    }
  }

  quality(routeKey: string): number | undefined {
    const series = this.routes.get(routeKey);
    if (
      !series?.summary ||
      series.healthTier === undefined ||
      series.latencyTier === undefined ||
      series.summary.latestEpoch <= this.epoch() - bucketCount ||
      (series.summary.complete >= 4 && series.summary.timed < 4)
    ) {
      return undefined;
    }
    return healthWeights[series.healthTier]! * latencyWeights[series.latencyTier]!;
  }

  outputEstimate(modelKey: string, bound: number): number | undefined {
    const summary = this.models.get(modelKey)?.summary;
    if (!summary?.outputs || summary.latestEpoch <= this.epoch() - bucketCount) return undefined;
    return Math.min(bound, Math.round(summary.outputTokens / summary.outputs));
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.routes.clear();
    this.channels.clear();
    this.models.clear();
  }

  private epoch(): number {
    return Math.floor(this.now() / bucketMs);
  }

  private refresh(): void {
    const epoch = this.epoch();
    for (const map of [this.routes, this.channels, this.models]) {
      for (const [key, series] of map) {
        refreshSeries(series, epoch);
        if (!series.buckets.size) map.delete(key);
      }
    }
    if (!this.routes.size && !this.channels.size && !this.models.size && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
