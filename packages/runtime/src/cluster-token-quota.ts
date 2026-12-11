import type { RedisClient } from "bun";
import { rateLimitTokenWindow, withRedisDeadline, type PendingAcquire } from "./cluster-redis.ts";

const SETTLE_TPM_LUA = `
local key = KEYS[1]
local expiry = redis.call('PEXPIRETIME', key)
if expiry < 0 or expiry ~= redis.call('PEXPIRETIME', KEYS[2]) or redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
redis.call('INCRBY', key, ARGV[2])
return 1
`;

function adjustRateLimitTokens(
  redis: RedisClient,
  key: string,
  window: string,
  delta: number,
): Promise<boolean> {
  return withRedisDeadline(
    redis.send("EVAL", [SETTLE_TPM_LUA, "2", key, key + ":window", window, String(delta)]),
    250,
  ).then(
    (reply) => reply === 1,
    () => false,
  );
}

export function redisTokenSettlement(
  item: PendingAcquire,
  reply: unknown,
  isCurrent: () => boolean,
  onAdjusted?: (delta: number) => void,
) {
  const window = rateLimitTokenWindow(reply);
  if (!window) return undefined;
  const { redis, keys, estimatedTokens } = item;
  const estimate = Number(estimatedTokens);
  let settled = false;
  return async (actual: number) => {
    if (settled || !Number.isSafeInteger(actual) || actual < 0) return;
    settled = true;
    const delta = actual - estimate;
    if (
      delta &&
      isCurrent() &&
      redis.connected &&
      (await adjustRateLimitTokens(redis, keys.tpmKey, window, delta))
    )
      onAdjusted?.(delta);
  };
}

export async function refundAbandonedRateLimitTokens(
  redis: RedisClient,
  items: PendingAcquire[],
  reply: unknown,
): Promise<void> {
  if (!Array.isArray(reply) || reply.length !== items.length || !redis.connected) return;
  await Promise.all(
    items.map((item, index) => {
      const window = rateLimitTokenWindow(reply[index]);
      if (window)
        return adjustRateLimitTokens(
          redis,
          item.keys.tpmKey,
          window,
          -Number(item.estimatedTokens),
        );
    }),
  );
}
