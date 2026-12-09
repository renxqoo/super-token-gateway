import { expect, spyOn, test } from "bun:test";
import { ClusterCoordinator } from "@gateway/runtime";
import { RedisClusterConnection } from "../../packages/runtime/src/cluster-connection.ts";
import { BATCH_ACQUIRE_LUA, batchAcquireSha } from "../../packages/runtime/src/cluster-redis.ts";

const redisUrl = Bun.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const limits = { rpm: 1000, tpm: 1000, concurrency: 1 };
const ingress = { ip: "198.51.100.67", limit: 100, windowMs: 60_000, timeoutMs: 25 };

test.each(["api_key", "billing-account", "channel"])(
  "property: Redis enforces %s quota while only channels contribute routing load",
  async (scope) => {
    const coordinator = new ClusterCoordinator({
      redisUrl,
      namespace: `channel-load-property-${crypto.randomUUID()}`,
    });
    const key = `${scope}:fixture`;
    const quotas = { rpm: 100, tpm: 100, concurrency: 1 };
    try {
      await coordinator.start();
      const admitted = await coordinator.acquireRateLimit(key, quotas, 10);
      expect(admitted.ok).toBe(true);
      expect(await coordinator.acquireRateLimit(key, quotas, 10)).toEqual({
        ok: false,
        reason: "concurrency",
      });
      expect(coordinator.getChannelLoad(key, quotas)).toMatchObject(
        scope === "channel"
          ? { active: 1, pressure: 1 }
          : { active: 0, rpmUtilization: 0, tpmUtilization: 0, pressure: 0 },
      );
      if (admitted.ok) admitted.release();
      expect(coordinator.getChannelLoad(key, quotas).active).toBe(0);
    } finally {
      await coordinator.close();
    }
  },
);

test.each([false, true])(
  "property: an expired short Redis IP quota request does not time out standard admission in the same flush (short first=%s)",
  async (shortFirst) => {
    const namespace = `deadline-property-${crypto.randomUUID()}`;
    const coord = new ClusterCoordinator({ redisUrl, namespace });
    const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const releaseDelayed = Promise.withResolvers<void>();
    const send = Bun.RedisClient.prototype.send;
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      if (
        command === "EVALSHA" &&
        args[0] === batchAcquireSha &&
        args.some((arg) => arg.startsWith(`${namespace}:rl:conc:`))
      ) {
        await releaseDelayed.promise;
      }
      return send.call(this, command, args);
    });
    try {
      await Promise.all([coord.start(), redis.connect()]);
      expect(await redis.send("SCRIPT", ["LOAD", BATCH_ACQUIRE_LUA])).toBe(batchAcquireSha);
      const acquire = (short: boolean) =>
        coord.acquireRateLimit(
          short ? "short" : "standard",
          limits,
          1,
          30_000,
          undefined,
          short ? ingress : undefined,
        );
      const first = acquire(shortFirst);
      const second = acquire(!shortFirst);
      const [short, standard] = shortFirst ? [first, second] : [second, first];
      expect(await short).toEqual({ ok: false, reason: "ingress_quota_unavailable" });
      releaseDelayed.resolve();
      const normal = await standard;
      expect(normal).toMatchObject({ ok: true });
      if (normal.ok) normal.release();
      expect(coord.isRedisConnected()).toBe(true);
    } finally {
      releaseDelayed.resolve();
      mock.mockRestore();
      await coord.close();
      redis.close();
    }
  },
);

test.each([
  [false, false],
  [true, false],
  [true, true],
] as const)(
  "property: mixed Redis quotas stay within the admission cap and preserve standard admission (short first=%s, expires=%s)",
  async (shortFirst, expireShort) => {
    const namespace = `admission-cap-property-${crypto.randomUUID()}`;
    const coord = new ClusterCoordinator({ redisUrl, namespace });
    const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const started = Array.from({ length: 16 }, () => Promise.withResolvers<void>());
    const release = Promise.withResolvers<void>();
    const releaseShort = Promise.withResolvers<void>();
    const send = Bun.RedisClient.prototype.send;
    let submitted = 0;
    let active = 0;
    let peak = 0;
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      if (
        command !== "EVALSHA" ||
        args[0] !== batchAcquireSha ||
        !args.some((arg) => arg.startsWith(`${namespace}:rl:conc:`))
      ) {
        return send.call(this, command, args);
      }
      active++;
      peak = Math.max(peak, active);
      const start = started[submitted++];
      start?.resolve();
      try {
        if (expireShort && args.includes(`${namespace}:rl:conc:short`)) await releaseShort.promise;
        else if (!expireShort || !args.includes(`${namespace}:rl:conc:standard`))
          await release.promise;
        return await send.call(this, command, args);
      } finally {
        active--;
      }
    });
    try {
      await Promise.all([coord.start(), redis.connect()]);
      expect(await redis.send("SCRIPT", ["LOAD", BATCH_ACQUIRE_LUA])).toBe(batchAcquireSha);
      const pending = [];
      for (let index = 0; index < 15; index++) {
        pending.push(coord.acquireRateLimit(`held-${index}`, limits, 1, 3_000 - 1));
        await started[index]!.promise;
      }
      const acquire = (short: boolean) =>
        coord.acquireRateLimit(
          short ? "short" : "standard",
          limits,
          1,
          3_000 - 1,
          undefined,
          short ? { ...ingress, timeoutMs: expireShort ? ingress.timeoutMs : 1_000 } : undefined,
        );
      const first = acquire(shortFirst);
      const second = acquire(!shortFirst);
      const [short, standard] = shortFirst ? [first, second] : [second, first];
      pending.push(first, second);
      await started[15]!.promise;
      if (expireShort) {
        expect(await short).toEqual({ ok: false, reason: "ingress_quota_unavailable" });
        expect(await standard).toMatchObject({ ok: true });
      }
      release.resolve();
      releaseShort.resolve();
      const permits = await Promise.all(pending);
      for (const permit of permits) if (permit.ok) permit.release();
      expect(permits).toHaveLength(17);
      expect(permits.filter((permit) => permit.ok)).toHaveLength(expireShort ? 16 : 17);
      expect(peak).toBe(16);
    } finally {
      release.resolve();
      releaseShort.resolve();
      mock.mockRestore();
      await coord.close();
      redis.close();
    }
  },
  10_000,
);

test.each([
  "deferred short batch is served",
  "short timeout preserves queued standard",
  "persistent short outage releases queued standard",
  "queued short reaches its deadline before dispatch",
] as const)(
  "property: at the Redis admission cap, %s when only one slot opens",
  async (scenario) => {
    const namespace = `single-slot-${crypto.randomUUID()}`;
    const coord = new ClusterCoordinator({ redisUrl, namespace });
    const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const standardStarts = Array.from({ length: 15 }, (_, index) => `held-${index}`);
    const labels = [...standardStarts, "first-standard", "short", "next-standard"];
    const commands = new Map(
      labels.map((label) => [
        label,
        { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() },
      ]),
    );
    const resumed = Promise.withResolvers<string>();
    const send = Bun.RedisClient.prototype.send;
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      if (command === "EVALSHA" && args[0] === batchAcquireSha) {
        for (const [label, gate] of commands) {
          if (!args.includes(`${namespace}:rl:conc:${label}`)) continue;
          gate.started.resolve();
          if (label === "short" || label === "next-standard") resumed.resolve(label);
          await gate.release.promise;
          break;
        }
      }
      return send.call(this, command, args);
    });
    const permits: ReturnType<typeof coord.acquireRateLimit>[] = [];
    const start = (key: string, timeoutMs?: number) => {
      const pending = coord.acquireRateLimit(
        key,
        limits,
        1,
        2_900,
        undefined,
        timeoutMs === undefined ? undefined : { ...ingress, timeoutMs },
      );
      permits.push(pending);
      return pending;
    };
    try {
      await Promise.all([coord.start(), redis.connect()]);
      expect(await redis.send("SCRIPT", ["LOAD", BATCH_ACQUIRE_LUA])).toBe(batchAcquireSha);
      for (const label of standardStarts) {
        start(
          label,
          scenario === "persistent short outage releases queued standard" ? 500 : undefined,
        );
        await commands.get(label)!.started.promise;
      }

      if (scenario === "deferred short batch is served") {
        const short = start("short", 1_000);
        const standard = start("first-standard");
        await commands.get("first-standard")!.started.promise;
        start("next-standard");
        commands.get("first-standard")!.release.resolve();
        expect(await resumed.promise).toBe("short");
        expect(await standard).toMatchObject({ ok: true });
        commands.get("short")!.release.resolve();
        expect(await short).toMatchObject({ ok: true });
      } else if (scenario === "short timeout preserves queued standard") {
        const short = start("short", 25);
        await commands.get("short")!.started.promise;
        const next = start("next-standard");
        expect(await short).toEqual({ ok: false, reason: "ingress_quota_unavailable" });
        commands.get("held-0")!.release.resolve();
        commands.get("next-standard")!.release.resolve();
        expect(await next).toMatchObject({ ok: true });
      } else if (scenario === "queued short reaches its deadline before dispatch") {
        const short = start("short", 25);
        const standard = start("first-standard");
        await commands.get("first-standard")!.started.promise;
        expect(
          await Promise.race([short, Bun.sleep(200).then(() => "short quota still pending")]),
        ).toEqual({ ok: false, reason: "ingress_quota_unavailable" });
        const next = start("next-standard");
        commands.get("first-standard")!.release.resolve();
        expect(await standard).toMatchObject({ ok: true });
        expect(await resumed.promise).toBe("next-standard");
        commands.get("next-standard")!.release.resolve();
        expect(await next).toMatchObject({ ok: true });
      } else {
        start("short", 500);
        await commands.get("short")!.started.promise;
        const outstanding = permits.slice();
        let rejected = false;
        const next = start("next-standard").then((result) => {
          rejected = !result.ok;
          return result;
        });
        for (const result of await Promise.all(outstanding)) {
          expect(result).toEqual({ ok: false, reason: "ingress_quota_unavailable" });
        }
        expect(rejected).toBe(false);
        expect(await next).toEqual({ ok: false, reason: "unavailable" });
      }
    } finally {
      for (const gate of commands.values()) gate.release.resolve();
      for (const permit of await Promise.all(permits)) if (permit.ok) permit.release();
      mock.mockRestore();
      await coord.close();
      redis.close();
    }
  },
  10_000,
);

test.each(["serialization", "script cache miss", "late reply"] as const)(
  "property: Redis short quota cutoff is enforced across %s",
  async (scenario) => {
    const namespace = `acquire-dispatch-cutoff-${crypto.randomUUID()}`;
    const coord = new ClusterCoordinator({ redisUrl, namespace });
    const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const expiredIp = "198.51.100.41";
    const expiredKey = `${namespace}:rl:conc:expired`;
    const survivorIp = "198.51.100.42";
    const sent: { command: string; hasExpired: boolean }[] = [];
    const now = performance.now.bind(performance);
    const ingressKeyFor = RedisClusterConnection.prototype.ingressKeyFor;
    const send = Bun.RedisClient.prototype.send;
    let skew = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => now() + skew);
    const serialize = spyOn(RedisClusterConnection.prototype, "ingressKeyFor").mockImplementation(
      function (this: RedisClusterConnection, ip: string) {
        if (scenario === "serialization" && ip === expiredIp) skew = 200;
        return ingressKeyFor.call(this, ip);
      },
    );
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      if (
        ((command === "EVALSHA" && args[0] === batchAcquireSha) ||
          (command === "EVAL" && args[0] === BATCH_ACQUIRE_LUA)) &&
        args.some((arg) => arg.startsWith(`${namespace}:rl:conc:`))
      ) {
        const hasExpired = args.includes(expiredKey);
        sent.push({ command, hasExpired });
        if (scenario === "script cache miss" && command === "EVALSHA" && hasExpired) {
          skew = 200;
          throw new Error("NOSCRIPT cache entry disappeared");
        }
        if (scenario === "late reply" && hasExpired) {
          const result = await send.call(this, command, args);
          skew = 200;
          return result;
        }
      }
      return send.call(this, command, args);
    });
    try {
      await Promise.all([coord.start(), redis.connect()]);
      expect(await redis.send("SCRIPT", ["LOAD", BATCH_ACQUIRE_LUA])).toBe(batchAcquireSha);
      const expired = coord.acquireRateLimit("expired", limits, 1, 2_900, undefined, {
        ...ingress,
        ip: expiredIp,
        timeoutMs: 100,
      });
      if (scenario === "serialization") {
        const survivor = coord.acquireRateLimit("survivor", limits, 1, 2_900, undefined, {
          ...ingress,
          ip: survivorIp,
          timeoutMs: 1_000,
        });
        const permit = await survivor;
        expect(permit).toMatchObject({ ok: true });
        if (permit.ok) permit.release();
      }
      const result = await expired;
      if (result.ok) result.release();
      expect(result).toEqual({ ok: false, reason: "ingress_quota_unavailable" });
      expect(sent).toEqual(
        scenario === "serialization"
          ? [{ command: "EVALSHA", hasExpired: false }]
          : [{ command: "EVALSHA", hasExpired: true }],
      );
      if (scenario !== "late reply") {
        expect(await redis.send("EXISTS", [`${namespace}:ingress:ip:${expiredIp}`])).toBe(0);
      } else {
        const cleanupDeadline = now() + 1_000;
        while (Number(await redis.send("ZCARD", [expiredKey])) !== 0 && now() < cleanupDeadline) {
          await Bun.sleep(5);
        }
        expect(await redis.send("ZCARD", [expiredKey])).toBe(0);
      }
    } finally {
      mock.mockRestore();
      serialize.mockRestore();
      clock.mockRestore();
      await coord.close();
      redis.close();
    }
  },
);
