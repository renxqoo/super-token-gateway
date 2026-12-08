export type SubsidyBudgetCheckResult = {
  allowed: boolean;
  used_atoms: bigint;
  limit_atoms: bigint;
  ratio: number;
  previous_ratio: number;
  release?: () => Promise<void>;
  confirm?: () => void;
};

export function currentUtcHourBucket(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const h = String(d.getUTCHours()).padStart(2, "0");
  return `${y}${m}${day}${h}`;
}

export class LocalSubsidyBudgetTracker {
  private readonly buckets = new Map<string, { bucket: string; used: bigint }>();

  async consume(
    scopeKey: string,
    lossAtoms: bigint,
    limitAtoms: bigint,
    consumeRedis: (
      scopeKey: string,
      bucket: string,
      lossAtoms: bigint,
      limitAtoms: bigint,
    ) => Promise<{ allowed: boolean; used: bigint } | null>,
    nowMs = Date.now(),
    redisConfigured = false,
    releaseRedis?: (bucket: string) => Promise<void>,
    confirmRedis?: (bucket: string) => void,
  ): Promise<SubsidyBudgetCheckResult> {
    if (lossAtoms <= 0n) {
      return {
        allowed: true,
        used_atoms: 0n,
        limit_atoms: limitAtoms,
        ratio: 0,
        previous_ratio: 0,
      };
    }
    if (limitAtoms <= 0n) {
      return {
        allowed: false,
        used_atoms: 0n,
        limit_atoms: 0n,
        ratio: 1,
        previous_ratio: 1,
      };
    }
    const bucket = currentUtcHourBucket(nowMs);
    const redisRes = await consumeRedis(scopeKey, bucket, lossAtoms, limitAtoms);
    if (redisRes) {
      const prevUsed = redisRes.allowed ? redisRes.used - lossAtoms : redisRes.used;
      const denom = Number(limitAtoms);
      return {
        allowed: redisRes.allowed,
        used_atoms: redisRes.used,
        limit_atoms: limitAtoms,
        ratio: denom > 0 ? Number(redisRes.used) / denom : 1,
        previous_ratio: denom > 0 ? Number(prevUsed) / denom : 1,
        ...(redisRes.allowed && releaseRedis ? { release: () => releaseRedis(bucket) } : {}),
        ...(redisRes.allowed && confirmRedis ? { confirm: () => confirmRedis(bucket) } : {}),
      };
    }
    if (redisConfigured) {
      await releaseRedis?.(bucket);
      return {
        allowed: false,
        used_atoms: limitAtoms,
        limit_atoms: limitAtoms,
        ratio: 1,
        previous_ratio: 1,
      };
    }
    let entry = this.buckets.get(scopeKey);
    if (!entry || entry.bucket !== bucket) {
      entry = { bucket, used: 0n };
      this.buckets.set(scopeKey, entry);
      if (this.buckets.size > 1024) {
        for (const [k, v] of this.buckets) {
          if (v.bucket !== bucket) this.buckets.delete(k);
        }
      }
    }
    const prevUsed = entry.used;
    const denom = Number(limitAtoms);
    const previousRatio = denom > 0 ? Number(prevUsed) / denom : 1;
    if (entry.used + lossAtoms > limitAtoms) {
      return {
        allowed: false,
        used_atoms: entry.used,
        limit_atoms: limitAtoms,
        ratio: previousRatio,
        previous_ratio: previousRatio,
      };
    }
    entry.used += lossAtoms;
    const charged = entry;
    let released = false;
    return {
      allowed: true,
      used_atoms: entry.used,
      limit_atoms: limitAtoms,
      ratio: denom > 0 ? Number(entry.used) / denom : 1,
      previous_ratio: previousRatio,
      ...(releaseRedis
        ? {
            release: async () => {
              if (released) return;
              released = true;
              charged.used -= lossAtoms;
            },
          }
        : {}),
    };
  }
}
