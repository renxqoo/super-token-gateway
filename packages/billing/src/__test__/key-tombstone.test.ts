import { describe, expect, test } from "bun:test";
import type { RedisClient } from "bun";
import {
  type HydratedOrgBalance,
  createMemoryQuotaGuard,
  createRedisQuotaGuard,
} from "../index.ts";

const ORG_A = "00000000-0000-7000-8000-000000000001";

function makeOrgSnap(overrides: Partial<HydratedOrgBalance> = {}): HydratedOrgBalance {
  return {
    organizationId: ORG_A,
    currency: "USD",
    cashAtoms: 1_000_000_000n,
    grantAtoms: 0n,
    subscriptionAtoms: 0n,
    exactAvailAtoms: 1_000_000_000n,
    balanceVersion: 1n,
    hydratedAsOfMs: 1_700_000_000_000,
    frozenDebt: false,
    nextExpiryMs: 0,
    ...overrides,
  };
}

describe("QuotaGuard key tombstone revocation and clearing", () => {
  test("MemoryQuotaGuard clears persistent and TTL tombstones and allows reserve() again", async () => {
    const now = 1_700_000_000_000;
    const qg = createMemoryQuotaGuard({ now: () => now, defaultGwId: "gw-1" });
    await qg.hydrateOrg(makeOrgSnap());

    await qg.revokeKeyTombstone("hash-persist");
    await qg.revokeKeyTombstone("hash-ttl", 60);
    expect(await qg.isKeyRevoked("hash-persist")).toBe(true);
    expect(await qg.isKeyRevoked("hash-ttl")).toBe(true);

    const rejected = await qg.reserve({
      organizationId: ORG_A,
      requestId: "req-blocked",
      keyHash: "hash-persist",
      maxEstAtoms: 100n,
    });
    expect(rejected).toEqual({
      status: "REJECT",
      reason: "KEY_REVOKED",
      nowMs: now,
      configEpoch: 0,
    });

    await qg.clearKeyTombstone("hash-persist");
    expect(await qg.isKeyRevoked("hash-persist")).toBe(false);
    expect(await qg.isKeyRevoked("hash-ttl")).toBe(true);

    const allowed = await qg.reserve({
      organizationId: ORG_A,
      requestId: "req-after-clear",
      keyHash: "hash-persist",
      maxEstAtoms: 100n,
    });
    expect(allowed.status).toBe("OK");

    await qg.clearKeyTombstone("hash-ttl");
    expect(await qg.isKeyRevoked("hash-ttl")).toBe(false);
    await qg.clearKeyTombstone("hash-never-set");
    expect(await qg.isKeyRevoked("hash-never-set")).toBe(false);
    await qg.close();
  });

  test("RedisQuotaGuard clears key tombstone via DEL on the exact prefixed key", async () => {
    const store = new Set<string>();
    const calls: { cmd: string; args: readonly (string | number)[] }[] = [];
    const fakeClient = {
      connected: true,
      connect: async () => undefined,
      close: () => undefined,
      send: async (cmd: string, args: readonly (string | number)[]) => {
        calls.push({ cmd, args });
        const key = String(args[0] ?? "");
        if (cmd === "SET") {
          store.add(key);
          return "OK";
        }
        if (cmd === "EXISTS") {
          return store.has(key) ? 1 : 0;
        }
        if (cmd === "DEL") {
          return store.delete(key) ? 1 : 0;
        }
        return null;
      },
    } as unknown as RedisClient;

    const qg = createRedisQuotaGuard(fakeClient, { keyPrefix: "stg_tomb" });
    await qg.revokeKeyTombstone("hash-redis");
    expect(await qg.isKeyRevoked("hash-redis")).toBe(true);

    await qg.clearKeyTombstone("hash-redis");
    expect(await qg.isKeyRevoked("hash-redis")).toBe(false);

    expect(calls).toEqual([
      { cmd: "SET", args: ["stg_tomb:key:revoked:hash-redis", "1"] },
      { cmd: "PUBLISH", args: ["stg_tomb:key:revoked", "hash-redis"] },
      { cmd: "EXISTS", args: ["stg_tomb:key:revoked:hash-redis"] },
      { cmd: "DEL", args: ["stg_tomb:key:revoked:hash-redis"] },
      { cmd: "PUBLISH", args: ["stg_tomb:key:unrevoked", "hash-redis"] },
      { cmd: "EXISTS", args: ["stg_tomb:key:revoked:hash-redis"] },
    ]);
    await qg.close();
  });
});
