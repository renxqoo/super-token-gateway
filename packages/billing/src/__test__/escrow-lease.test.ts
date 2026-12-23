import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { RedisClient } from "bun";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BILLING_LUA_SCRIPTS,
  type HydratedKeySpend,
  type HydratedOrgBalance,
  type QuotaGuard,
  computeSpendWindowKey,
  createRedisQuotaGuard,
} from "../index.ts";

const REDIS_BIN = Bun.which("redis-server") ?? "/opt/homebrew/opt/redis/bin/redis-server";

let tempDir = "";
let redisProc: Bun.Subprocess | null = null;
let redisUrl = "";
let rawRedis: RedisClient | null = null;
let orgSeq = 0;

function nextOrgId(): string {
  orgSeq += 1;
  return `00000000-0000-7000-8000-${String(orgSeq).padStart(12, "0")}`;
}

function nextKeyId(n: number): string {
  return `00000000-0000-7000-9000-${String(n).padStart(12, "0")}`;
}

async function findFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to allocate port");
  await new Promise<void>((done) => srv.close(() => done()));
  return addr.port;
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await Bun.sleep(20);
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

function makeOrgSnap(
  orgId: string,
  avail: bigint,
  version: bigint,
  extra?: Partial<HydratedOrgBalance>,
): HydratedOrgBalance {
  return {
    organizationId: orgId,
    currency: "USD",
    cashAtoms: avail,
    grantAtoms: 0n,
    subscriptionAtoms: 0n,
    exactAvailAtoms: avail,
    balanceVersion: version,
    hydratedAsOfMs: Date.now(),
    frozenDebt: false,
    nextExpiryMs: 0,
    ...extra,
  };
}

function makeKeySnap(
  apiKeyId: string,
  windowKey: string,
  spent: bigint,
  version: bigint,
): HydratedKeySpend {
  return {
    apiKeyId,
    windowKey,
    currency: "USD",
    spentAtoms: spent,
    spendVersion: version,
  };
}

async function getEvalShaCalls(): Promise<number> {
  const info = String(await rawRedis!.send("INFO", ["commandstats"]));
  const m = /cmdstat_evalsha:calls=(\d+)/.exec(info);
  return m ? Number(m[1]) : 0;
}

async function warmUpOrg(
  qg: QuotaGuard,
  orgId: string,
  count: number,
  avail: bigint,
  opts?: {
    keyHash?: string;
    apiKeyId?: string;
    spendLimitAtoms?: bigint;
    spendWindowKey?: string;
    startVer?: bigint;
  },
): Promise<{ avail: bigint; ver: bigint; keySpent: bigint; keyVer: bigint }> {
  let curAvail = avail;
  let ver = opts?.startVer ?? 1n;
  let keySpent = 0n;
  let keyVer = 1n;
  const reqs = Array.from({ length: count }, (_, i) => `warm-${orgId.slice(-6)}-${i}`);
  const admitted = await Promise.all(
    reqs.map((requestId) =>
      qg.reserve({
        organizationId: orgId,
        requestId,
        maxEstAtoms: 100n,
        ...(opts?.keyHash ? { keyHash: opts.keyHash } : {}),
        ...(opts?.apiKeyId ? { apiKeyId: opts.apiKeyId } : {}),
        ...(opts?.spendLimitAtoms !== undefined
          ? {
              spendLimitAtoms: opts.spendLimitAtoms,
              spendLimitWindow: "DAILY" as const,
              windowKey: opts.spendWindowKey,
            }
          : {}),
      }),
    ),
  );
  expect(admitted.every((r) => r.status === "OK")).toBe(true);
  curAvail -= BigInt(count) * 10n;
  ver += 1n;
  if (opts?.apiKeyId && opts?.spendWindowKey) {
    keySpent += BigInt(count) * 10n;
    keyVer += 1n;
  }
  const snap = makeOrgSnap(orgId, curAvail, ver);
  const kSnap =
    opts?.apiKeyId && opts?.spendWindowKey
      ? makeKeySnap(opts.apiKeyId, opts.spendWindowKey, keySpent, keyVer)
      : null;
  await qg.syncSettleBatch(
    reqs.map((requestId) => ({
      organizationId: orgId,
      requestId,
      orgBalance: snap,
      actualCostAtoms: 10n,
      ...(kSnap ? { keySpend: kSnap, keySpendWindow: "DAILY" as const } : {}),
    })),
  );
  return { avail: curAvail, ver, keySpent, keyVer };
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "stg-escrow-test-"));
  const port = await findFreePort();
  redisProc = Bun.spawn(
    [
      REDIS_BIN,
      "--bind",
      "127.0.0.1",
      "--port",
      String(port),
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      tempDir,
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, LC_ALL: "C", LANG: "C" } },
  );
  redisUrl = `redis://127.0.0.1:${port}`;
  rawRedis = new RedisClient(redisUrl, {
    connectionTimeout: 1_000,
    enableOfflineQueue: false,
    autoReconnect: true,
    maxRetries: 2,
  });
  await waitFor(async () => {
    try {
      if (!rawRedis!.connected) await rawRedis!.connect();
      return (await rawRedis!.send("PING", [])) === "PONG" ? true : null;
    } catch {
      return null;
    }
  });
});

afterAll(async () => {
  rawRedis?.close();
  if (redisProc) {
    redisProc.kill();
    await redisProc.exited.catch(() => undefined);
  }
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("Tier-2 Escrow Leases + Instant Revocation Pub/Sub (real Redis)", () => {
  test("new lease Lua scripts have valid sha1 digests and zero Lua comments", () => {
    for (const name of [
      "ACQUIRE_ESCROW_LEASE",
      "SHRINK_ESCROW_LEASE",
      "SYNC_SETTLE_ESCROW",
    ] as const) {
      const def = BILLING_LUA_SCRIPTS[name];
      expect(def.name).toBe(name);
      expect(def.sha1).toMatch(/^[0-9a-f]{40}$/);
      expect(def.source).not.toContain("--");
    }
  });

  test("cold org (< 24 reqs) uses exact per-request holds and opens 0 extra Pub/Sub connections", async () => {
    const prefix = "stg_esc_cold";
    const qg = createRedisQuotaGuard(redisUrl, { keyPrefix: prefix, defaultGwId: "gw-cold" });
    try {
      const orgId = nextOrgId();
      await qg.hydrateOrg(makeOrgSnap(orgId, 1_000_000n, 1n));
      const res = await Promise.all(
        Array.from({ length: 16 }, (_, i) =>
          qg.reserve({
            organizationId: orgId,
            requestId: `cold-${i}`,
            maxEstAtoms: 500n,
          }),
        ),
      );
      expect(res.every((r) => r.status === "OK")).toBe(true);
      const st = await qg.inspectOrgState(orgId);
      expect(st?.holdsCount).toBe(16);
      expect(st?.inflight).toBe(16);
      expect(st?.reservedAtoms).toBe(8_000n);

      const numsub = (await rawRedis!.send("PUBSUB", [
        "NUMSUB",
        `${prefix}:key:revoked`,
      ])) as unknown[];
      expect(Number(numsub[1] ?? 0)).toBe(0);

      await Promise.all(Array.from({ length: 16 }, (_, i) => qg.releaseHold(orgId, `cold-${i}`)));
      const end = await qg.inspectOrgState(orgId);
      expect([end?.holdsCount, end?.inflight, end?.reservedAtoms]).toEqual([0, 0, 0n]);
    } finally {
      await qg.close();
    }
  });

  test("warm org acquires 1 escrow lease, serves 500 concurrent requests with 0 RESERVE calls, settles via SYNC_SETTLE_ESCROW, and auto-releases after idle", async () => {
    const prefix = "stg_esc_warm";
    const qg = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-warm",
      escrowWarmupCount: 24,
      escrowIdleReleaseMs: 120,
      escrowTtlMs: 10_000,
    });
    try {
      const orgId = nextOrgId();
      const initAvail = 10_000_000n;
      await qg.hydrateOrg(makeOrgSnap(orgId, initAvail, 1n));
      let { avail, ver } = await warmUpOrg(qg, orgId, 24, initAvail);

      const beforeEvalSha = await getEvalShaCalls();
      const reqIds = Array.from({ length: 500 }, (_, i) => `hot-${i}`);
      const results = await Promise.all(
        reqIds.map((requestId) =>
          qg.reserve({
            organizationId: orgId,
            requestId,
            maxEstAtoms: 100n,
          }),
        ),
      );
      expect(results.every((r) => r.status === "OK")).toBe(true);
      const afterReserveEvalSha = await getEvalShaCalls();
      expect(afterReserveEvalSha - beforeEvalSha).toBeLessThanOrEqual(2);

      const stMid = await qg.inspectOrgState(orgId);
      expect(stMid?.holdsCount).toBe(1);
      expect(stMid?.inflight).toBe(1);
      expect(stMid?.reservedAtoms).toBe(51_200n);

      const dup = await qg.reserve({
        organizationId: orgId,
        requestId: "hot-0",
        maxEstAtoms: 100n,
      });
      expect(dup.status === "REJECT" && dup.reason).toBe("DUPLICATE_REQUEST");

      const topUp = await qg.topUpHold(orgId, "hot-0", 50n);
      expect(topUp).toEqual({ status: "OK", newHoldAtoms: 150n });

      const beforeRenew = await getEvalShaCalls();
      const renewed = await qg.renewHoldBatch(
        reqIds.map((requestId) => ({ orgId, requestId, ttlMs: 10_000 })),
      );
      expect(renewed.every(Boolean)).toBe(true);
      expect(await getEvalShaCalls()).toBe(beforeRenew);

      const beforeSettleEval = await getEvalShaCalls();
      for (const slice of [reqIds.slice(0, 250), reqIds.slice(250)]) {
        avail -= BigInt(slice.length) * 40n;
        ver += 1n;
        const snap = makeOrgSnap(orgId, avail, ver);
        const settled = await qg.syncSettleBatch(
          slice.map((requestId) => ({
            organizationId: orgId,
            requestId,
            orgBalance: snap,
            actualCostAtoms: 40n,
          })),
        );
        expect(settled.every((r) => r.released)).toBe(true);
      }
      expect((await getEvalShaCalls()) - beforeSettleEval).toBe(2);

      const stPostSettle = await qg.inspectOrgState(orgId);
      expect(stPostSettle?.availAtoms).toBe(avail);
      expect(stPostSettle?.balanceVersion).toBe(ver);
      expect(stPostSettle?.reservedAtoms).toBe(41_200n);

      await waitFor(async () => {
        const st = await qg.inspectOrgState(orgId);
        return st && st.holdsCount === 0 && st.reservedAtoms === 0n ? st : null;
      }, 2_000);

      const stEnd = await qg.inspectOrgState(orgId);
      expect([stEnd?.holdsCount, stEnd?.inflight, stEnd?.reservedAtoms, stEnd?.availAtoms]).toEqual(
        [0, 0, 0n, avail],
      );
      expect(await qg.listActiveHoldOrgs()).toEqual([]);
    } finally {
      await qg.close();
    }
  });

  test("warm org with DAILY key spend limit conserves both org and key reserved_atoms to 0", async () => {
    const prefix = "stg_esc_keyspend";
    const qg = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-ks",
      escrowWarmupCount: 24,
      escrowIdleReleaseMs: 100,
    });
    try {
      const orgId = nextOrgId();
      const keyId = nextKeyId(10);
      const wk = computeSpendWindowKey("DAILY", Date.now());
      const initAvail = 50_000_000n;
      const spendLimit = 10_000_000n;
      await qg.hydrateOrg(makeOrgSnap(orgId, initAvail, 1n));
      await qg.hydrateKey(makeKeySnap(keyId, wk, 0n, 1n), "DAILY");
      let { avail, ver, keySpent, keyVer } = await warmUpOrg(qg, orgId, 24, initAvail, {
        apiKeyId: keyId,
        spendLimitAtoms: spendLimit,
        spendWindowKey: wk,
      });

      const reqIds = Array.from({ length: 120 }, (_, i) => `ks-${i}`);
      const res = await Promise.all(
        reqIds.map((requestId) =>
          qg.reserve({
            organizationId: orgId,
            requestId,
            apiKeyId: keyId,
            maxEstAtoms: 200n,
            spendLimitAtoms: spendLimit,
            spendLimitWindow: "DAILY",
          }),
        ),
      );
      expect(res.every((r) => r.status === "OK" && r.lease.spendWindowKey === wk)).toBe(true);

      const midOrg = await qg.inspectOrgState(orgId);
      const midKey = await qg.inspectKeySpend(keyId, wk);
      expect(midOrg?.holdsCount).toBe(1);
      expect(midOrg?.reservedAtoms).toBe(midKey?.reservedAtoms);
      expect(midKey!.reservedAtoms).toBeGreaterThanOrEqual(24_000n);

      avail -= 120n * 80n;
      ver += 1n;
      keySpent += 120n * 80n;
      keyVer += 1n;
      const orgSnap = makeOrgSnap(orgId, avail, ver);
      const keySnap = makeKeySnap(keyId, wk, keySpent, keyVer);
      await qg.syncSettleBatch(
        reqIds.map((requestId) => ({
          organizationId: orgId,
          requestId,
          orgBalance: orgSnap,
          keySpend: keySnap,
          keySpendWindow: "DAILY",
          actualCostAtoms: 80n,
        })),
      );
      await qg.releaseIdleEscrowLeases?.();

      const endOrg = await qg.inspectOrgState(orgId);
      const endKey = await qg.inspectKeySpend(keyId, wk);
      expect([
        endOrg?.holdsCount,
        endOrg?.inflight,
        endOrg?.reservedAtoms,
        endOrg?.availAtoms,
      ]).toEqual([0, 0, 0n, avail]);
      expect([endKey?.spentAtoms, endKey?.reservedAtoms, endKey?.spendVersion]).toEqual([
        keySpent,
        0n,
        keyVer,
      ]);
    } finally {
      await qg.close();
    }
  });

  test("Pub/Sub key revocation, pre-revoked key protection, unrevoke, and config invalidation work immediately across instances", async () => {
    const prefix = "stg_esc_pubsub";
    const gw = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-ps",
      escrowWarmupCount: 24,
      escrowIdleReleaseMs: 5_000,
    });
    const consoleQg = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "console-ps",
      enableEscrowLeases: false,
    });
    try {
      const orgId = nextOrgId();
      await gw.hydrateOrg(makeOrgSnap(orgId, 10_000_000n, 1n));
      await consoleQg.revokeKeyTombstone("kh-pre-revoked");

      await warmUpOrg(gw, orgId, 24, 10_000_000n, { keyHash: "kh-active" });

      const firstLease = await gw.reserve({
        organizationId: orgId,
        requestId: "ps-1",
        keyHash: "kh-active",
        maxEstAtoms: 100n,
      });
      expect(firstLease.status).toBe("OK");
      await gw.releaseHold(orgId, "ps-1");
      expect((await gw.inspectOrgState(orgId))?.holdsCount).toBe(1);

      const preRev = await gw.reserve({
        organizationId: orgId,
        requestId: "ps-prerev",
        keyHash: "kh-pre-revoked",
        maxEstAtoms: 100n,
      });
      expect(preRev.status === "REJECT" && preRev.reason).toBe("KEY_REVOKED");

      await consoleQg.revokeKeyTombstone("kh-active");
      const revRejected = await waitFor(async () => {
        const r = await gw.reserve({
          organizationId: orgId,
          requestId: `ps-rev-${crypto.randomUUID().slice(0, 8)}`,
          keyHash: "kh-active",
          maxEstAtoms: 100n,
        });
        if (r.status === "OK") {
          await gw.releaseHold(orgId, r.lease.requestId);
          return null;
        }
        return r;
      }, 2_000);
      expect(revRejected.status === "REJECT" && revRejected.reason).toBe("KEY_REVOKED");

      await consoleQg.clearKeyTombstone("kh-active");
      const restored = await waitFor(async () => {
        const r = await gw.reserve({
          organizationId: orgId,
          requestId: `ps-unrev-${crypto.randomUUID().slice(0, 8)}`,
          keyHash: "kh-active",
          maxEstAtoms: 100n,
        });
        if (r.status !== "OK") return null;
        await gw.releaseHold(orgId, r.lease.requestId);
        return r;
      }, 2_000);
      expect(restored.status).toBe("OK");

      const newEpoch = await consoleQg.publishConfigEpoch();
      expect(newEpoch).toBeGreaterThanOrEqual(1);
      await waitFor(async () => {
        const st = await gw.inspectOrgState(orgId);
        return st && st.holdsCount === 0 && st.reservedAtoms === 0n ? st : null;
      }, 2_000);
    } finally {
      await gw.close();
      await consoleQg.close();
    }
  });

  test("low-balance warm org falls back cleanly to exact RESERVE with 0 false 402s and 0 overdrafts", async () => {
    const prefix = "stg_esc_lowbal";
    const qg = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-lb",
      escrowWarmupCount: 24,
      escrowIdleReleaseMs: 100,
    });
    try {
      const orgId = nextOrgId();
      await qg.hydrateOrg(makeOrgSnap(orgId, 100_000n, 1n));
      const { ver } = await warmUpOrg(qg, orgId, 24, 100_000n);

      await qg.syncBalance(makeOrgSnap(orgId, 10_000n, ver + 1n));

      const burst = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          qg.reserve({
            organizationId: orgId,
            requestId: `lb-${i}`,
            maxEstAtoms: 2_000n,
          }),
        ),
      );
      const okReqs = burst.filter((r) => r.status === "OK");
      const rejReqs = burst.filter(
        (r) => r.status === "REJECT" && r.reason === "INSUFFICIENT_BALANCE",
      );
      expect(okReqs).toHaveLength(5);
      expect(rejReqs).toHaveLength(35);

      const finalSnap = makeOrgSnap(orgId, 0n, ver + 2n);
      await qg.syncSettleBatch(
        okReqs.map((r) => ({
          organizationId: orgId,
          requestId: r.lease.requestId,
          orgBalance: finalSnap,
          actualCostAtoms: 2_000n,
        })),
      );
      await qg.releaseIdleEscrowLeases?.();

      const end = await qg.inspectOrgState(orgId);
      expect([end?.availAtoms, end?.reservedAtoms, end?.holdsCount, end?.inflight]).toEqual([
        0n,
        0n,
        0,
        0,
      ]);

      const org2 = nextOrgId();
      await qg.hydrateOrg(makeOrgSnap(org2, 200_000n, 1n));
      const w2 = await warmUpOrg(qg, org2, 24, 200_000n);
      await qg.syncBalance(makeOrgSnap(org2, 16_000n, w2.ver + 1n));
      const rFirst = await qg.reserve({
        organizationId: org2,
        requestId: "lb2-0",
        maxEstAtoms: 1_500n,
      });
      expect(rFirst.status).toBe("OK");
      const burst2 = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          qg.reserve({
            organizationId: org2,
            requestId: `lb2-next-${i}`,
            maxEstAtoms: 2_500n,
          }),
        ),
      );
      const ok2 = burst2.filter((r) => r.status === "OK");
      expect(ok2).toHaveLength(5);
      await qg.releaseHold(org2, "lb2-0");
      await Promise.all(ok2.map((r) => qg.releaseHold(org2, r.lease.requestId)));
      await qg.releaseIdleEscrowLeases?.();
      const end2 = await qg.inspectOrgState(org2);
      expect([end2?.reservedAtoms, end2?.holdsCount, end2?.inflight]).toEqual([0n, 0, 0]);
    } finally {
      await qg.close();
    }
  });

  test("simulated SIGKILL leaves lease in holds:meta and sweepOrphanHolds reclaims 100% of reserved_atoms to 0", async () => {
    const prefix = "stg_esc_sigkill";
    const deadGw = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-doomed",
      escrowWarmupCount: 24,
      escrowIdleReleaseMs: 60_000,
      escrowTtlMs: 30_000,
    });
    const worker = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "worker-sweeper",
      enableEscrowLeases: false,
    });
    try {
      const orgId = nextOrgId();
      const keyId = nextKeyId(99);
      const wk = computeSpendWindowKey("DAILY", Date.now());
      await deadGw.hydrateOrg(makeOrgSnap(orgId, 20_000_000n, 1n));
      await deadGw.hydrateKey(makeKeySnap(keyId, wk, 0n, 1n), "DAILY");
      await warmUpOrg(deadGw, orgId, 24, 20_000_000n, {
        apiKeyId: keyId,
        spendLimitAtoms: 10_000_000n,
        spendWindowKey: wk,
      });

      const inflight = await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          deadGw.reserve({
            organizationId: orgId,
            requestId: `kill-${i}`,
            apiKeyId: keyId,
            maxEstAtoms: 300n,
            spendLimitAtoms: 10_000_000n,
            spendLimitWindow: "DAILY",
          }),
        ),
      );
      expect(inflight.every((r) => r.status === "OK")).toBe(true);

      const beforeSweepOrg = await worker.inspectOrgState(orgId);
      const beforeSweepKey = await worker.inspectKeySpend(keyId, wk);
      expect(beforeSweepOrg?.holdsCount).toBe(1);
      expect(beforeSweepOrg?.inflight).toBe(1);
      expect(beforeSweepOrg!.reservedAtoms).toBeGreaterThan(0n);
      expect(beforeSweepKey?.reservedAtoms).toBe(beforeSweepOrg?.reservedAtoms);

      const swept = await worker.sweepOrphanHolds({ deadGraceMs: 0 });
      expect(swept).toEqual({ orgsScanned: 1, holdsSwept: 1 });

      const afterSweepOrg = await worker.inspectOrgState(orgId);
      const afterSweepKey = await worker.inspectKeySpend(keyId, wk);
      expect([
        afterSweepOrg?.holdsCount,
        afterSweepOrg?.inflight,
        afterSweepOrg?.reservedAtoms,
      ]).toEqual([0, 0, 0n]);
      expect(afterSweepKey?.reservedAtoms).toBe(0n);
      expect(await worker.listActiveHoldOrgs()).toEqual([]);
    } finally {
      await deadGw.close();
      await worker.close();
    }
  });

  test("symptom: cross-instance grant revocation or debt freeze via syncBalance immediately invalidates active escrow lease on gateway without affecting sibling warm orgs", async () => {
    const prefix = "stg_esc_orginv";
    const gw = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-orginv",
      escrowWarmupCount: 24,
      escrowIdleReleaseMs: 30_000,
      escrowTtlMs: 30_000,
    });
    const consoleQg = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "console-orginv",
      enableEscrowLeases: false,
    });
    try {
      const orgA = nextOrgId();
      const orgB = nextOrgId();
      await consoleQg.hydrateOrg(makeOrgSnap(orgA, 10_000_000n, 1n));
      await consoleQg.hydrateOrg(makeOrgSnap(orgB, 10_000_000n, 1n));
      const wA = await warmUpOrg(gw, orgA, 24, 10_000_000n);
      const wB = await warmUpOrg(gw, orgB, 24, 10_000_000n);

      const rA0 = await gw.reserve({
        organizationId: orgA,
        requestId: "oi-a-0",
        maxEstAtoms: 5_000n,
      });
      const rB0 = await gw.reserve({
        organizationId: orgB,
        requestId: "oi-b-0",
        maxEstAtoms: 5_000n,
      });
      expect(rA0.status).toBe("OK");
      expect(rB0.status).toBe("OK");
      await gw.releaseHold(orgA, "oi-a-0");
      await gw.releaseHold(orgB, "oi-b-0");

      const beforeA = await gw.inspectOrgState(orgA);
      const beforeB = await gw.inspectOrgState(orgB);
      expect(beforeA?.holdsCount).toBe(1);
      expect(beforeB?.holdsCount).toBe(1);

      await consoleQg.syncBalance(makeOrgSnap(orgA, 12_000_000n, wA.ver + 1n));
      await Bun.sleep(100);
      const afterTopupA = await gw.inspectOrgState(orgA);
      expect(afterTopupA?.holdsCount).toBe(1);

      await consoleQg.syncBalance(makeOrgSnap(orgA, 1_000n, wA.ver + 2n));
      const droppedA = await waitFor(async () => {
        const st = await gw.inspectOrgState(orgA);
        return st && st.holdsCount === 0 && st.reservedAtoms === 0n ? st : null;
      }, 2_000);
      expect(droppedA.availAtoms).toBe(1_000n);

      const rejA = await gw.reserve({
        organizationId: orgA,
        requestId: "oi-a-post-revoke",
        maxEstAtoms: 5_000n,
      });
      expect(rejA.status).toBe("REJECT");
      if (rejA.status === "REJECT") expect(rejA.reason).toBe("INSUFFICIENT_BALANCE");

      const siblingB = await gw.inspectOrgState(orgB);
      expect(siblingB?.holdsCount).toBe(1);

      await consoleQg.syncBalance(makeOrgSnap(orgB, 0n, wB.ver + 1n, { frozenDebt: true }));
      await waitFor(async () => {
        const st = await gw.inspectOrgState(orgB);
        return st && st.holdsCount === 0 && st.reservedAtoms === 0n ? st : null;
      }, 2_000);

      const rejB = await gw.reserve({
        organizationId: orgB,
        requestId: "oi-b-frozen",
        maxEstAtoms: 5_000n,
      });
      expect(rejB.status).toBe("REJECT");
      if (rejB.status === "REJECT") expect(rejB.reason).toBe("FROZEN_DEBT");
    } finally {
      await gw.close();
      await consoleQg.close();
    }
  });
});
