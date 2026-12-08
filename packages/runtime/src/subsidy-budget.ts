export type SubsidyBudgetCheckResult = {
  allowed: boolean;
  used_atoms: bigint;
  limit_atoms: bigint;
  ratio: number;
  previous_ratio: number;
};

export function currentUtcHourBucket(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const h = String(d.getUTCHours()).padStart(2, "0");
  return `${y}${m}${day}${h}`;
}

export type SubsidyBudgetBackend = {
  readonly redisUrl: string | undefined;
  consumeRedisSubsidyBudget(
    scopeKey: string,
    bucket: string,
    lossAtoms: bigint,
    limitAtoms: bigint,
  ): Promise<{ allowed: boolean; used: bigint } | null>;
  adjustRedisSubsidyBudget(
    scopeKey: string,
    bucket: string,
    deltaAtoms: bigint,
  ): Promise<bigint | null>;
};

export class LocalSubsidyBudgetTracker {
  private readonly buckets = new Map<string, { bucket: string; used: bigint }>();

  constructor(private readonly backend?: SubsidyBudgetBackend) {}

  async consume(
    scopeKey: string,
    lossAtoms: bigint,
    limitAtoms: bigint,
    nowMs = Date.now(),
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
    const redisRes = this.backend
      ? await this.backend.consumeRedisSubsidyBudget(scopeKey, bucket, lossAtoms, limitAtoms)
      : null;
    if (redisRes) {
      const prevUsed = redisRes.allowed ? redisRes.used - lossAtoms : redisRes.used;
      const denom = Number(limitAtoms);
      return {
        allowed: redisRes.allowed,
        used_atoms: redisRes.used,
        limit_atoms: limitAtoms,
        ratio: denom > 0 ? Number(redisRes.used) / denom : 1,
        previous_ratio: denom > 0 ? Number(prevUsed) / denom : 1,
      };
    }
    if (this.backend?.redisUrl) {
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
    return {
      allowed: true,
      used_atoms: entry.used,
      limit_atoms: limitAtoms,
      ratio: denom > 0 ? Number(entry.used) / denom : 1,
      previous_ratio: previousRatio,
    };
  }

  async adjust(scopeKey: string, deltaAtoms: bigint, nowMs = Date.now()): Promise<bigint> {
    if (deltaAtoms === 0n) return 0n;
    const bucket = currentUtcHourBucket(nowMs);
    const redisRes = this.backend
      ? await this.backend.adjustRedisSubsidyBudget(scopeKey, bucket, deltaAtoms)
      : null;
    if (redisRes !== null) return redisRes;
    if (this.backend?.redisUrl) return 0n;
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
    const next = entry.used + deltaAtoms;
    entry.used = next > 0n ? next : 0n;
    return entry.used;
  }
}
