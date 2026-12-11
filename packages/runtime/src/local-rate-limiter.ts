const rateWindowMs = 60_000;

type BucketState = {
  windowStartMs: number;
  reqCount: number;
  tokenCount: bigint;
  active: number;
};

export type ChannelLoadSnapshot = {
  active: number;
  concurrencyUtilization: number;
  rpmUtilization: number;
  tpmUtilization: number;
  pressure: number;
};

export class LocalRateLimiter {
  private readonly buckets = new Map<string, BucketState>();
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  getUtilization(key: string, maxConcurrency: number): number {
    if (!Number.isFinite(maxConcurrency) || maxConcurrency <= 0) return 0;
    const b = this.buckets.get(key);
    if (!b || b.active <= 0) return 0;
    return Math.min(1, b.active / maxConcurrency);
  }

  getLoad(
    key: string,
    limits: { rpm: number; tpm?: number | undefined; concurrency: number },
    estimatedTokens = 0,
  ): ChannelLoadSnapshot {
    const b = this.buckets.get(key);
    const hasTpm =
      limits.tpm !== undefined &&
      Number.isFinite(limits.tpm) &&
      limits.tpm > 0 &&
      limits.tpm < Number.MAX_SAFE_INTEGER;
    if (!b) {
      const tpmUtilization =
        hasTpm && estimatedTokens > 0 ? Math.min(1, estimatedTokens / limits.tpm!) : 0;
      return {
        active: 0,
        concurrencyUtilization: 0,
        rpmUtilization: 0,
        tpmUtilization,
        pressure: tpmUtilization,
      };
    }
    const t = this.now();
    const expired = t - b.windowStartMs >= 60_000;
    const reqCount = expired ? 0 : b.reqCount;
    const tokenCount = expired ? 0 : Number(b.tokenCount);
    const concurrencyUtilization =
      Number.isFinite(limits.concurrency) && limits.concurrency > 0 && b.active > 0
        ? Math.min(1, b.active / limits.concurrency)
        : 0;
    const rpmUtilization =
      Number.isFinite(limits.rpm) && limits.rpm > 0 && reqCount > 0
        ? Math.min(1, reqCount / limits.rpm)
        : 0;
    const projectedTokens = tokenCount + Math.max(0, estimatedTokens);
    const tpmUtilization =
      hasTpm && projectedTokens > 0 ? Math.min(1, projectedTokens / limits.tpm!) : 0;
    return {
      active: b.active,
      concurrencyUtilization,
      rpmUtilization,
      tpmUtilization,
      pressure: Math.min(1, Math.max(concurrencyUtilization, rpmUtilization, tpmUtilization)),
    };
  }

  acquire(
    key: string,
    limits: { rpm: number; tpm: number; concurrency: number },
    estimatedTokens: number,
  ):
    | { ok: true; release: () => void; settleTokens: (actual: number) => void }
    | { ok: false; reason: "rpm" | "tpm" | "concurrency" } {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { windowStartMs: t, reqCount: 0, tokenCount: 0n, active: 0 };
      this.buckets.set(key, b);
    }
    if (t - b.windowStartMs >= 60_000) {
      b.windowStartMs = t;
      b.reqCount = 0;
      b.tokenCount = 0n;
    }
    if (b.active >= limits.concurrency) return { ok: false, reason: "concurrency" };
    if (b.reqCount >= limits.rpm) return { ok: false, reason: "rpm" };
    const estimate = BigInt(estimatedTokens);
    if (b.tokenCount + estimate > limits.tpm) return { ok: false, reason: "tpm" };
    b.reqCount++;
    b.tokenCount += estimate;
    b.active++;
    const windowStart = b.windowStartMs;
    let released = false;
    let settled = false;
    return {
      ok: true,
      settleTokens: (actual) => {
        if (settled || !Number.isSafeInteger(actual) || actual < 0) return;
        settled = true;
        if (b.windowStartMs === windowStart && this.now() - windowStart < rateWindowMs)
          b.tokenCount += BigInt(actual) - estimate;
      },
      release: () => {
        if (released) return;
        released = true;
        if (b.active > 0) b.active--;
      },
    };
  }
}

type ShadowRateWindow = { windowStartMs: number; reqCount: number; tokenCount: number };
type SaturationHint = { untilMs: number; reason: "rpm" | "tpm" | "concurrency" };

export class ChannelLoadTracker {
  private readonly activeCounts = new Map<string, number>();
  private readonly windows = new Map<string, ShadowRateWindow>();
  private readonly hints = new Map<string, SaturationHint>();
  private nextPruneAt = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  private pruneExpired(now: number): void {
    if (now < this.nextPruneAt) return;
    this.nextPruneAt = now + rateWindowMs;
    for (const [key, window] of this.windows) {
      if (now - window.windowStartMs >= rateWindowMs) this.windows.delete(key);
    }
    for (const [key, hint] of this.hints) {
      if (hint.untilMs <= now) this.hints.delete(key);
    }
  }

  onGranted(key: string, estimatedTokens: number): (delta: number) => void {
    const t = this.now();
    this.pruneExpired(t);
    this.activeCounts.set(key, (this.activeCounts.get(key) ?? 0) + 1);
    this.hints.delete(key);
    let w = this.windows.get(key);
    if (!w || t - w.windowStartMs >= rateWindowMs) {
      w = { windowStartMs: t, reqCount: 0, tokenCount: 0 };
      this.windows.set(key, w);
    }
    w.reqCount++;
    if (Number.isFinite(estimatedTokens) && estimatedTokens > 0) {
      w.tokenCount += estimatedTokens;
    }
    const window = w;
    return (delta) => {
      if (this.windows.get(key) !== window || this.now() - window.windowStartMs >= rateWindowMs)
        return;
      window.tokenCount = Math.max(0, window.tokenCount + delta);
      if (delta < 0 && this.hints.get(key)?.reason === "tpm") this.hints.delete(key);
    };
  }

  onDenied(key: string, reason: string): void {
    if (reason !== "rpm" && reason !== "tpm" && reason !== "concurrency") return;
    const t = this.now();
    this.pruneExpired(t);
    const ttlMs = reason === "concurrency" ? 1_000 : 2_000;
    this.hints.set(key, { untilMs: t + ttlMs, reason });
  }

  onRelease(key: string): void {
    const cur = (this.activeCounts.get(key) ?? 0) - 1;
    if (cur > 0) this.activeCounts.set(key, cur);
    else this.activeCounts.delete(key);
    if (this.hints.get(key)?.reason === "concurrency") this.hints.delete(key);
  }

  getLoad(
    key: string,
    limits: { rpm: number; tpm?: number | undefined; concurrency: number },
    estimatedTokens = 0,
  ): ChannelLoadSnapshot {
    const active = this.activeCounts.get(key) ?? 0;
    const t = this.now();
    this.pruneExpired(t);
    const w = this.windows.get(key);
    const expired = !w || t - w.windowStartMs >= rateWindowMs;
    const reqCount = expired ? 0 : w.reqCount;
    const tokenCount = expired ? 0 : w.tokenCount;
    const hint = this.hints.get(key);
    const saturatedHint = hint && hint.untilMs > t ? 1 : 0;
    if (hint && hint.untilMs <= t) this.hints.delete(key);
    const concurrencyUtilization =
      Number.isFinite(limits.concurrency) && limits.concurrency > 0 && active > 0
        ? Math.min(1, active / limits.concurrency)
        : 0;
    const rpmUtilization =
      Number.isFinite(limits.rpm) && limits.rpm > 0 && reqCount > 0
        ? Math.min(1, reqCount / limits.rpm)
        : 0;
    const hasTpm =
      limits.tpm !== undefined &&
      Number.isFinite(limits.tpm) &&
      limits.tpm > 0 &&
      limits.tpm < Number.MAX_SAFE_INTEGER;
    const projectedTokens = tokenCount + Math.max(0, estimatedTokens);
    const tpmUtilization =
      hasTpm && projectedTokens > 0 ? Math.min(1, projectedTokens / limits.tpm!) : 0;
    return {
      active,
      concurrencyUtilization,
      rpmUtilization,
      tpmUtilization,
      pressure: Math.min(
        1,
        Math.max(concurrencyUtilization, rpmUtilization, tpmUtilization, saturatedHint),
      ),
    };
  }
}
