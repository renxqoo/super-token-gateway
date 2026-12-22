import type { SQL } from "bun";

export type ApiKeyUsageTrackerOptions = {
  readonly flushIntervalMs?: number | undefined;
  readonly maxPendingKeys?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly onFlushError?: ((error: unknown, count: number) => void) | undefined;
};

export interface ApiKeyUsageTracker {
  touch(apiKeyId: string, nowMs?: number): void;
  start(): void;
  flush(): Promise<void>;
  close(): Promise<void>;
  pendingCount(): number;
}

const DEFAULT_FLUSH_INTERVAL_MS = 5_000;
const DEFAULT_MAX_PENDING_KEYS = 10_000;
const MAX_FLUSH_PASSES = 4;

export function createApiKeyUsageTracker(
  db: SQL,
  options: ApiKeyUsageTrackerOptions = {},
): ApiKeyUsageTracker {
  const flushIntervalMs = Math.max(
    50,
    Math.trunc(options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS),
  );
  const maxPendingKeys = Math.max(
    1,
    Math.trunc(options.maxPendingKeys ?? DEFAULT_MAX_PENDING_KEYS),
  );
  const maxRetainedKeys = maxPendingKeys * 2;
  const nowMs = options.nowMs ?? (() => Date.now());

  const pending = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let inflightFlush: Promise<boolean> | null = null;
  let nextAutoFlushAllowedAtMs = 0;
  let closed = false;

  async function writeBatch(batch: readonly [string, number][]): Promise<void> {
    if (batch.length === 0) return;
    if (typeof (db as unknown) !== "function") return;
    const ids = batch.map(([id]) => id);
    const timestamps = batch.map(([, tsMs]) => new Date(tsMs).toISOString());
    const idsParam = typeof db.array === "function" ? db.array(ids, "UUID") : ids;
    const timestampsParam =
      typeof db.array === "function" ? db.array(timestamps, "TIMESTAMPTZ") : timestamps;
    await db`
      UPDATE public.api_keys AS k
      SET last_used_at = GREATEST(COALESCE(k.last_used_at, '-infinity'::timestamptz), v.ts)
      FROM UNNEST(${idsParam}, ${timestampsParam}) AS v(id, ts)
      WHERE k.id = v.id
        AND (k.last_used_at IS NULL OR k.last_used_at < v.ts)
    `;
  }

  async function runBatch(): Promise<boolean> {
    if (pending.size === 0) return true;
    const batch = Array.from(pending.entries());
    pending.clear();
    batch.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    try {
      await writeBatch(batch);
      nextAutoFlushAllowedAtMs = 0;
      return true;
    } catch (error) {
      for (const [id, ts] of batch) {
        const current = pending.get(id);
        if (current === undefined) {
          if (pending.size < maxRetainedKeys) {
            pending.set(id, ts);
          }
        } else if (ts > current) {
          pending.set(id, ts);
        }
      }
      nextAutoFlushAllowedAtMs = nowMs() + flushIntervalMs;
      if (options.onFlushError) {
        options.onFlushError(error, batch.length);
      } else {
        console.error(
          JSON.stringify({
            service: "gateway",
            event: "api_key_usage_flush_failed",
            count: batch.length,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      return false;
    }
  }

  function startFlushPass(): Promise<boolean> {
    if (inflightFlush) return inflightFlush;
    if (pending.size === 0) return Promise.resolve(true);
    const run = runBatch().finally(() => {
      if (inflightFlush === run) {
        inflightFlush = null;
      }
      if (!closed && pending.size >= maxPendingKeys && nowMs() >= nextAutoFlushAllowedAtMs) {
        void startFlushPass();
      }
    });
    inflightFlush = run;
    return run;
  }

  async function flush(): Promise<void> {
    if (inflightFlush) {
      await inflightFlush;
    }
    let passes = 0;
    while (pending.size > 0 && passes < MAX_FLUSH_PASSES) {
      passes += 1;
      const ok = await startFlushPass();
      if (!ok) break;
    }
  }

  return {
    touch(apiKeyId: string, timestampMs?: number): void {
      if (!apiKeyId) return;
      const ts = timestampMs ?? nowMs();
      if (!Number.isFinite(ts) || Math.abs(ts) > 8.64e15) return;
      const prev = pending.get(apiKeyId);
      if (prev === undefined || ts > prev) {
        pending.set(apiKeyId, ts);
      }
      if (
        !closed &&
        pending.size >= maxPendingKeys &&
        !inflightFlush &&
        nowMs() >= nextAutoFlushAllowedAtMs
      ) {
        void startFlushPass();
      }
    },

    start(): void {
      if (timer) return;
      closed = false;
      timer = setInterval(() => {
        if (!closed && pending.size > 0) {
          void startFlushPass();
        }
      }, flushIntervalMs);
      timer.unref();
    },

    flush,

    async close(): Promise<void> {
      closed = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      await flush();
    },

    pendingCount(): number {
      return pending.size;
    },
  };
}
