import { expect, spyOn, test } from "bun:test";
import { ClusterCoordinator } from "@gateway/runtime";
import {
  BATCH_RENEW_LUA,
  RENEW_LUA,
  batchRenewSha,
  renewSha,
} from "../../packages/runtime/src/cluster-redis.ts";

const redisUrl = Bun.env.REDIS_URL ?? "redis://127.0.0.1:6379";

test("property: redis TPM settlement adjusts its own window once and cannot touch a replacement window", async () => {
  const namespace = `tpm-property-${crypto.randomUUID()}`;
  const coordinator = new ClusterCoordinator({ redisUrl, namespace });
  const peer = new ClusterCoordinator({ redisUrl, namespace });
  const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
  const limits = { rpm: 100, tpm: 100, concurrency: 2 };
  const key = `${namespace}:rl:tpm:work`;
  try {
    await Promise.all([coordinator.start(), peer.start(), redis.connect()]);
    const first = await coordinator.acquireRateLimit("work", limits, 90);
    if (!first.ok || !first.settleTokens) throw new Error("Expected a TPM reservation");
    first.release();
    expect(await peer.acquireRateLimit("work", limits, 20)).toEqual({ ok: false, reason: "tpm" });
    await first.settleTokens(10);
    await first.settleTokens(15);
    expect(await redis.get(key)).toBe("10");
    const next = await peer.acquireRateLimit("work", limits, 20);
    if (!next.ok || !next.settleTokens) throw new Error("Expected the released TPM capacity");
    await redis.send("SET", [key, "17", "PX", "25000"]);
    await next.settleTokens(5);
    expect(await redis.get(key)).toBe("17");
    next.release();
    await redis.del(key);
    const abandoned = await coordinator.acquireRateLimit("work", limits, 40);
    if (!abandoned.ok || !abandoned.settleTokens)
      throw new Error("Expected an original reservation");
    const sameExpiry = String(await redis.send("PEXPIRETIME", [key]));
    await redis.del(key);
    const replacement = await peer.acquireRateLimit("work", limits, 60);
    if (!replacement.ok || !replacement.settleTokens)
      throw new Error("Expected a replacement reservation");
    await redis.send("PEXPIREAT", [key, sameExpiry]);
    await redis.send("PEXPIREAT", [key + ":window", sameExpiry]);
    await abandoned.settleTokens(0);
    expect(await redis.get(key)).toBe("60");
    await replacement.settleTokens(20);
    expect(await redis.get(key)).toBe("20");
    abandoned.release();
    replacement.release();
  } finally {
    await Promise.allSettled([coordinator.close(), peer.close()]);
    await redis.send("DEL", [key, key + ":window"]).catch(() => undefined);
    redis.close();
  }
});

test.each([1_200, 3_600])(
  "property: a transient Redis renewal failure preserves the existing permit and retries before its cutoff (TTL %i ms)",
  async (ttl) => {
    const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const namespace = `renewal-property-${crypto.randomUUID()}`;
    const coordinator = new ClusterCoordinator({ redisUrl, namespace });
    const peer = new ClusterCoordinator({ redisUrl, namespace });
    const limits = { rpm: 100, tpm: 100, concurrency: 1 };
    const key = `${namespace}:rl:conc:work`;
    const failed = Promise.withResolvers<void>();
    const retried = Promise.withResolvers<void>();
    const revoked = Promise.withResolvers<void>();
    const send = Bun.RedisClient.prototype.send;
    let failOnce = true;
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      const matching =
        command === "EVALSHA" &&
        (args[0] === renewSha || args[0] === batchRenewSha) &&
        args.includes(key);
      if (matching && failOnce) {
        failOnce = false;
        failed.resolve();
        throw new Error("Transient renewal failure");
      }
      const result = await send.call(this, command, args);
      if (matching && (result === 1 || (Array.isArray(result) && result[0] === 1))) {
        retried.resolve();
      }
      return result;
    });
    const held: { release(): void }[] = [];
    try {
      await Promise.all([redis.connect(), coordinator.start(), peer.start()]);
      await Promise.all(
        [RENEW_LUA, BATCH_RENEW_LUA].map((script) => redis.send("SCRIPT", ["LOAD", script])),
      );
      const first = await coordinator.acquireRateLimit("work", limits, 1, ttl, revoked.resolve);
      expect(first).toMatchObject({ ok: true });
      if (!first.ok) return;
      held.push(first);

      const members = () => redis.send("ZRANGE", [key, "0", "-1"]) as Promise<string[]>;
      const initial = await members();
      expect(initial).toHaveLength(1);
      const originalExpiry = Number(await redis.send("ZSCORE", [key, initial[0]!]));
      await failed.promise;
      expect(await peer.acquireRateLimit("work", limits, 1, ttl)).toEqual({
        ok: false,
        reason: "concurrency",
      });
      expect(
        await Promise.race([
          retried.promise.then(() => "renewed"),
          revoked.promise.then(() => "revoked"),
        ]),
      ).toBe("renewed");
      expect(await members()).toEqual(initial);
      const renewedExpiry = Number(await redis.send("ZSCORE", [key, initial[0]!]));
      expect(renewedExpiry).toBeGreaterThan(originalExpiry);
      expect(await peer.acquireRateLimit("work", limits, 1, ttl)).toEqual({
        ok: false,
        reason: "concurrency",
      });
    } finally {
      for (const permit of held) permit.release();
      mock.mockRestore();
      await Promise.all([coordinator.close(), peer.close()]);
      redis.close();
    }
  },
  12_000,
);
