import { expect, test } from "bun:test";
import { once } from "node:events";
import { ClusterCoordinator } from "@gateway/runtime";
import {
  redisUrl,
  waitForRedisState,
  redisProc,
  startEphemeralRedis,
} from "./cluster-and-media-fixture.ts";

export function registerPermitLifecycleCases() {
  test.each([
    { releasedLeft: 0, releasedRight: 2 },
    { releasedLeft: 1, releasedRight: 1 },
    { releasedLeft: 3, releasedRight: 0 },
  ])(
    "batched Redis replacements reuse only the released slots (left=$releasedLeft, right=$releasedRight)",
    async ({ releasedLeft, releasedRight }) => {
      const namespace = `batch-replacements-${crypto.randomUUID()}`;
      const coordinator = new ClusterCoordinator({ redisUrl, namespace });
      const peer = new ClusterCoordinator({ redisUrl, namespace });
      const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
      const held: { release(): void }[] = [];
      try {
        await Promise.all([coordinator.start(), peer.start(), redis.connect()]);
        const groups = [
          { scope: "left", capacity: 3, released: releasedLeft },
          { scope: "right", capacity: 2, released: releasedRight },
          { scope: "retained", capacity: 4, released: 0 },
        ];
        const full = await Promise.all(
          groups.map(async ({ scope, capacity, released }) => {
            const limits = { rpm: 100, tpm: 100, concurrency: capacity };
            const acquire = async () => {
              const permit = await coordinator.acquireRateLimit(scope, limits, 1, 60_000);
              if (!permit.ok) throw new Error(`Initial ${scope} permit failed: ${permit.reason}`);
              held.push(permit);
              return permit;
            };
            const members = () =>
              redis.send("ZRANGE", [`${namespace}:rl:conc:${scope}`, "0", "-1"]) as Promise<
                string[]
              >;
            await Promise.all(Array.from({ length: capacity - released }, acquire));
            const retained = await members();
            expect(retained).toHaveLength(capacity - released);
            const removable = await Promise.all(Array.from({ length: released }, acquire));
            const initial = await members();
            expect(initial).toHaveLength(capacity);
            return { scope, capacity, released, limits, members, initial, retained, removable };
          }),
        );
        for (const { removable } of full) for (const permit of removable) permit.release();
        await Promise.all(
          full.map(async ({ scope, capacity, released, limits, members, initial, retained }) => {
            const requests = await Promise.all(
              Array.from({ length: released + 1 }, () =>
                coordinator.acquireRateLimit(scope, limits, 1, 60_000),
              ),
            );
            for (const result of requests) if (result.ok) held.push(result);
            expect(requests.filter((p) => p.ok)).toHaveLength(released);
            expect(requests.filter((p) => !p.ok)).toEqual([{ ok: false, reason: "concurrency" }]);
            const current = await members();
            expect(current).toHaveLength(capacity);
            expect(current.filter((member) => initial.includes(member)).sort()).toEqual(
              retained.sort(),
            );
            expect(await peer.acquireRateLimit(scope, limits, 1, 60_000)).toEqual({
              ok: false,
              reason: "concurrency",
            });
          }),
        );
      } finally {
        for (const permit of held) permit.release();
        redis.close();
        await Promise.all([coordinator.close(), peer.close()]);
      }
    },
  );

  test("transient Redis socket drop preserves live permits, flushes offline releases on reconnect, and revokes permits before expiry if Redis stays down", async () => {
    const admin = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const namespace = `resilience-${crypto.randomUUID()}`;
    const coordA = new ClusterCoordinator({ redisUrl, namespace });
    const coordB = new ClusterCoordinator({ redisUrl, namespace });
    const limits = { rpm: 10_000, tpm: 10_000, concurrency: 2 };
    try {
      await Promise.all([coordA.start(), coordB.start(), admin.connect()]);
      const groups = await Promise.all(
        [0, 1, 2].map(async (released) => {
          const key = `stream-${released}`;
          const acquire = async () => {
            const permit = await coordA.acquireRateLimit(key, limits, 1, 10_000);
            if (!permit.ok) throw new Error(`Initial ${key} permit failed: ${permit.reason}`);
            return permit;
          };
          const members = () =>
            admin.send("ZRANGE", [`${namespace}:rl:conc:${key}`, "0", "-1"]) as Promise<string[]>;
          const retained = await Promise.all(
            Array.from({ length: limits.concurrency - released }, acquire),
          );
          const retainedMembers = await members();
          expect(retainedMembers).toHaveLength(retained.length);
          const removable = await Promise.all(Array.from({ length: released }, acquire));
          expect(await coordB.acquireRateLimit(key, limits, 1, 10_000)).toEqual({
            ok: false,
            reason: "concurrency",
          });
          return { key, released, retained, retainedMembers, removable, members };
        }),
      );

      await admin.send("CLIENT", ["KILL", "TYPE", "normal", "SKIPME", "yes"]);
      await waitForRedisState(false, coordA);
      for (const { retained, removable } of groups) {
        for (const permit of [...retained, ...removable])
          expect(permit.signal?.aborted).toBe(false);
        for (const permit of removable) permit.release();
      }
      await waitForRedisState(true, coordA, coordB);
      for (const { key, released, retained, retainedMembers, members } of groups) {
        for (const permit of retained) expect(permit.signal?.aborted).toBe(false);
        expect((await members()).sort()).toEqual(retainedMembers.sort());
        const reopened = await Promise.all(
          Array.from({ length: released + 1 }, () =>
            coordB.acquireRateLimit(key, limits, 1, 10_000),
          ),
        );
        expect(reopened.filter((p) => p.ok)).toHaveLength(released);
        expect(reopened.filter((p) => !p.ok)).toEqual([{ ok: false, reason: "concurrency" }]);
        for (const permit of reopened) if (permit.ok) permit.release();
        for (const permit of retained) permit.release();
      }

      const batchPermits = await Promise.all(
        Array.from({ length: 300 }, (_, i) =>
          coordA.acquireRateLimit(
            `batch-${i % 10}`,
            { rpm: 10_000, tpm: 10_000, concurrency: 100 },
            1,
            1200,
          ),
        ),
      );
      expect(batchPermits.every((p) => p.ok)).toBe(true);
      await Bun.sleep(1500);
      for (const p of batchPermits) {
        if (p.ok) expect(p.signal?.aborted).toBe(false);
      }
      for (const p of batchPermits) {
        if (p.ok) p.release();
      }

      const expiring = await Promise.all(
        [450, 900].map(async (ttl) => {
          const key = `expiry-cutoff-${ttl}`;
          const permit = await coordA.acquireRateLimit(
            key,
            { rpm: 100, tpm: 100, concurrency: 1 },
            1,
            ttl,
          );
          if (!permit.ok || !permit.signal) throw new Error(`No live permit for ${ttl} ms TTL`);
          const revoked = Promise.withResolvers<number>();
          permit.signal.addEventListener("abort", () => revoked.resolve(Date.now()), {
            once: true,
          });
          return { key, signal: permit.signal, revoked: revoked.promise };
        }),
      );
      await admin.send("CLIENT", ["PAUSE", "3000", "WRITE"]);
      const expiries = await Promise.all(
        expiring.map(async ({ key, signal }) => {
          const redisKey = `${namespace}:rl:conc:${key}`;
          const members = (await admin.send("ZRANGE", [redisKey, "0", "-1"])) as string[];
          expect(members).toHaveLength(1);
          const expiry = Number(await admin.send("ZSCORE", [redisKey, members[0]!]));
          expect(signal.aborted).toBe(false);
          return expiry;
        }),
      );
      const redisExited = once(redisProc!, "exit");
      redisProc!.kill("SIGTERM");
      await redisExited;
      try {
        await waitForRedisState(false, coordA);
        for (const [index, { revoked }] of expiring.entries()) {
          expect(await revoked).toBeLessThan(expiries[index]!);
        }
      } finally {
        await startEphemeralRedis(Number(new URL(redisUrl).port));
        await waitForRedisState(true, coordA, coordB);
      }
    } finally {
      admin.close();
      await Promise.all([coordA.close(), coordB.close()]);
    }
  });
}
