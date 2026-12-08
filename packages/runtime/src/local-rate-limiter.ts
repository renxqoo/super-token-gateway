type BucketState = {
  windowStartMs: number;
  reqCount: number;
  tokenCount: number;
  active: number;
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

  acquire(
    key: string,
    limits: { rpm: number; tpm: number; concurrency: number },
    estimatedTokens: number,
  ): { ok: true; release: () => void } | { ok: false; reason: "rpm" | "tpm" | "concurrency" } {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { windowStartMs: t, reqCount: 0, tokenCount: 0, active: 0 };
      this.buckets.set(key, b);
    }
    if (t - b.windowStartMs >= 60_000) {
      b.windowStartMs = t;
      b.reqCount = 0;
      b.tokenCount = 0;
    }
    if (b.active >= limits.concurrency) return { ok: false, reason: "concurrency" };
    if (b.reqCount >= limits.rpm) return { ok: false, reason: "rpm" };
    if (b.tokenCount + estimatedTokens > limits.tpm) return { ok: false, reason: "tpm" };
    b.reqCount++;
    b.tokenCount += estimatedTokens;
    b.active++;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        if (b.active > 0) b.active--;
      },
    };
  }
}
