import type { RedisClient } from "bun";
import {
  SUBSIDY_BUDGET_LUA,
  evalPermitPrepared,
  subsidyBudgetSha,
  withRedisDeadline,
} from "./cluster-redis.ts";

const RETENTION_SECONDS = 7200;
export function subsidyReceiptKey(budgetKey: string, id: string): string {
  return `${budgetKey}:reservation:${id}`;
}

export async function updateRedisHourlySubsidyBudget(
  redis: RedisClient,
  key: string,
  lossAtoms: bigint,
  limitAtoms: bigint,
  reservationId?: string,
): Promise<{ allowed: boolean; used: bigint } | null> {
  try {
    const raw = await withRedisDeadline(
      evalPermitPrepared(redis, SUBSIDY_BUDGET_LUA, [
        subsidyBudgetSha,
        reservationId ? "2" : "1",
        key,
        ...(reservationId ? [subsidyReceiptKey(key, reservationId)] : []),
        lossAtoms.toString(),
        limitAtoms.toString(),
        String(RETENTION_SECONDS),
      ]),
      500,
    );
    if (!Array.isArray(raw) || raw.length < 2) return null;
    return {
      allowed: Number(raw[0]) === 1,
      used: BigInt(String(raw[1])),
    };
  } catch {
    return null;
  }
}

export class RedisSubsidyReleases {
  private readonly pending = new Map<string, { key: string; id: string; expiresAt: number }>();
  private flushing: Promise<void> | undefined;

  async release(redis: RedisClient | null, key: string, id: string): Promise<void> {
    if (redis && (await updateRedisHourlySubsidyBudget(redis, key, 0n, 0n, id))) return;
    this.pending.set(subsidyReceiptKey(key, id), {
      key,
      id,
      expiresAt: Date.now() + RETENTION_SECONDS * 1000,
    });
  }

  flush(redis: RedisClient): Promise<void> | undefined {
    if (!this.pending.size) return undefined;
    this.flushing ??= this.drain(redis).finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async drain(redis: RedisClient): Promise<void> {
    const now = Date.now();
    for (const [token, claim] of this.pending) {
      if (claim.expiresAt <= now) this.pending.delete(token);
    }
    const entries = [...this.pending];
    for (let offset = 0; offset < entries.length; offset += 64) {
      const results = await Promise.all(
        entries.slice(offset, offset + 64).map(async ([token, claim]) => {
          const result = await updateRedisHourlySubsidyBudget(redis, claim.key, 0n, 0n, claim.id);
          if (result && this.pending.get(token) === claim) this.pending.delete(token);
          return result;
        }),
      );
      if (results.some((result) => !result)) return;
    }
  }
}
