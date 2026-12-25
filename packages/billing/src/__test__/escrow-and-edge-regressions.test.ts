import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { RedisClient } from "bun";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEscrowLeaseManager } from "../escrow-lease.ts";
import { type EscrowLease, type EscrowOpsCtx, execSyncSettleEscrow } from "../escrow-lease-ops.ts";
import {
  type HydratedOrgBalance,
  type QuotaGuard,
  createMemoryQuotaGuard,
  createRedisEdgeIpGuard,
  createRedisQuotaGuard,
} from "../index.ts";
import { normalizeReserveRequest } from "../types.ts";

const REDIS_BIN = Bun.which("redis-server") ?? "/opt/homebrew/opt/redis/bin/redis-server";
const ORG_A = "00000000-0000-7000-8000-000000003b01";

let tempDir = "";
let redisProc: Bun.Subprocess | null = null;
let redisUrl = "";
let rawRedis: RedisClient | null = null;
let orgSeq = 3000;

function nextOrgId(): string {
  orgSeq += 1;
  return `00000000-0000-7000-8000-${String(orgSeq).padStart(12, "0")}`;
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

type MockSubClient = {
  connected: boolean;
  closed: boolean;
  subscribeCalls: number;
  listeners: { channels: string[]; cb: (msg: string, ch: string) => void }[];
  onclose: (() => void) | null;
  connect: () => Promise<void>;
  subscribe: (channels: string | string[], cb: (msg: string, ch: string) => void) => Promise<void>;
  close: () => void;
  emit: (channel: string, message: string) => void;
};

function createMockSubClient(): MockSubClient {
  const client: MockSubClient = {
    connected: false,
    closed: false,
    subscribeCalls: 0,
    listeners: [],
    onclose: null,
    async connect() {
      client.connected = true;
    },
    async subscribe(channels, cb) {
      client.subscribeCalls += 1;
      client.listeners.push({
        channels: Array.isArray(channels) ? channels : [channels],
        cb,
      });
    },
    close() {
      client.closed = true;
      client.connected = false;
    },
    emit(channel, message) {
      if (client.closed) return;
      for (const l of client.listeners) {
        if (l.channels.includes(channel)) l.cb(message, channel);
      }
    },
  };
  return client;
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "stg-m3b-esc-"));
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

describe("Escrow, minBalance, and EdgeIpGuard regressions", () => {
  test("P0-1a: in-flight OK direct reserve and acquireAndReserve never clear or bypass concurrent onKeyRevoked(K)", async () => {
    const keyHash = "kh-race-target";
    const now = Date.now();
    let releaseAcquire!: () => void;
    const acquireGate = new Promise<void>((r) => {
      releaseAcquire = r;
    });
    let acquireEntered!: () => void;
    const enteredP = new Promise<void>((r) => {
      acquireEntered = r;
    });
    const releasedLeaseIds: string[] = [];

    const mgr = createEscrowLeaseManager({
      prefix: "stg_rev_race",
      redisUrl: null,
      defaultGwId: "gw-race",
      warmupCount: 1,
      idleReleaseMs: 5_000,
      leaseTtlMs: 10_000,
      connectionTimeoutMs: 1_000,
      admitRunLua: async (name) => {
        if (name === "ACQUIRE_ESCROW_LEASE") {
          acquireEntered();
          await acquireGate;
          return [
            "OK",
            "esc:1",
            String(now),
            "1",
            "1",
            "51200",
            String(now + 10_000),
            "",
            "0",
            "0",
          ];
        }
        return null;
      },
      settleRunLua: async () => 1,
      settleLuaFlag: async (name, _keys, args) => {
        if (name === "RELEASE_HOLD") releasedLeaseIds.push(String(args[2]));
        return true;
      },
      orgKeys: (id) => [
        `stg_rev_race:quota:org:${id}`,
        `stg_rev_race:holds:meta:${id}`,
        `stg_rev_race:holds:exp:${id}`,
        "stg_rev_race:holds:active_orgs",
      ],
      epochKey: "stg_rev_race:config:epoch",
      isClosed: () => false,
    });

    try {
      mgr.recordCompleted(ORG_A, 1, now);

      const reqDirect = {
        organizationId: ORG_A,
        requestId: "race-direct-1",
        keyHash,
        maxEstAtoms: 100n,
      };
      const nDirect = normalizeReserveRequest(reqDirect, 30_000, "gw-race", now);
      const revGenBeforeDirect = mgr.getKeyRevocationGen();
      mgr.onKeyRevoked(keyHash);
      mgr.noteDirectReserveResult(
        reqDirect,
        {
          status: "OK",
          nowMs: now,
          configEpoch: 1,
          lease: nDirect.toLease(null, now, 1, 1n),
        },
        revGenBeforeDirect,
      );
      expect(mgr.isEligible(reqDirect, nDirect, now)).toBe(false);

      mgr.onKeyUnrevoked(keyHash);
      mgr.noteDirectReserveResult(
        reqDirect,
        {
          status: "OK",
          nowMs: now,
          configEpoch: 1,
          lease: nDirect.toLease(null, now, 1, 1n),
        },
        revGenBeforeDirect,
      );
      expect(mgr.tryReserveSync(reqDirect, nDirect, now)).toBeNull();

      const reqAcq = {
        organizationId: ORG_A,
        requestId: "race-acq-1",
        keyHash,
        maxEstAtoms: 100n,
      };
      const nAcq = normalizeReserveRequest(reqAcq, 30_000, "gw-race", now);
      const acqPromise = mgr.acquireAndReserve(reqAcq, nAcq);
      await enteredP;
      mgr.onKeyRevoked(keyHash);
      releaseAcquire();
      const acqResult = await acqPromise;

      expect(acqResult).toBeNull();
      expect(mgr.isEligible(reqAcq, nAcq, Date.now())).toBe(false);
      expect(mgr.tryReserveSync(reqAcq, nAcq, Date.now())).toBeNull();
    } finally {
      await mgr.close();
    }
    expect(releasedLeaseIds.length).toBeGreaterThanOrEqual(1);
  });

  test("P0-1b: EscrowLeaseManager closes and recreates subClient on disconnect so Pub/Sub listeners never stack", async () => {
    const clients: MockSubClient[] = [];
    const now = Date.now();
    const mgr = createEscrowLeaseManager({
      prefix: "stg_reconn",
      redisUrl: null,
      duplicateSubClient: async () => {
        const c = createMockSubClient();
        clients.push(c);
        return c as unknown as RedisClient;
      },
      defaultGwId: "gw-rc",
      warmupCount: 1,
      idleReleaseMs: 5_000,
      leaseTtlMs: 10_000,
      connectionTimeoutMs: 1_000,
      admitRunLua: async () => [
        "OK",
        "esc:rc",
        String(now),
        "1",
        "1",
        "51200",
        String(now + 10_000),
        "",
        "0",
        "0",
      ],
      settleRunLua: async () => 1,
      settleLuaFlag: async () => true,
      orgKeys: (id) => [
        `stg_reconn:quota:org:${id}`,
        `stg_reconn:holds:meta:${id}`,
        `stg_reconn:holds:exp:${id}`,
        "stg_reconn:holds:active_orgs",
      ],
      epochKey: "stg_reconn:config:epoch",
      isClosed: () => false,
    });

    try {
      mgr.recordCompleted(ORG_A, 1, now);
      for (let cycle = 0; cycle < 4; cycle++) {
        const req = {
          organizationId: ORG_A,
          requestId: `rc-${cycle}`,
          maxEstAtoms: 100n,
        };
        const n = normalizeReserveRequest(req, 30_000, "gw-rc", now);
        const res = await mgr.acquireAndReserve(req, n);
        expect(res?.status).toBe("OK");
        if (cycle < 3) {
          const active = clients[cycle]!;
          active.onclose?.();
          expect(active.closed).toBe(true);
        }
      }

      expect(clients).toHaveLength(4);
      expect(clients.every((c) => c.subscribeCalls === 1)).toBe(true);
      expect(clients.slice(0, 3).every((c) => c.closed)).toBe(true);
      expect(clients[3]!.closed).toBe(false);

      const genBefore = mgr.getKeyRevocationGen();
      for (const c of clients) {
        c.emit("stg_reconn:key:revoked", "kh-single-fire");
      }
      expect(mgr.getKeyRevocationGen()).toBe(genBefore + 1);
    } finally {
      await mgr.close();
    }
  });

  test("P0-2: topUpHold with spendLimitAtoms against an unbound escrowed lease rejects with KEY_UNHYDRATED in real Redis", async () => {
    const prefix = "stg_m3b_ksl";
    const qg = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-ksl",
      escrowWarmupCount: 4,
      escrowIdleReleaseMs: 30_000,
      escrowTtlMs: 30_000,
    });
    try {
      const orgId = nextOrgId();
      await qg.hydrateOrg(makeOrgSnap(orgId, 10_000_000n, 1n));

      const warmIds = Array.from({ length: 4 }, (_, i) => `ksl-w-${i}`);
      for (const requestId of warmIds) {
        const r = await qg.reserve({ organizationId: orgId, requestId, maxEstAtoms: 100n });
        expect(r.status).toBe("OK");
      }
      await qg.syncSettleBatch(
        warmIds.map((requestId) => ({
          organizationId: orgId,
          requestId,
          orgBalance: makeOrgSnap(orgId, 9_999_000n, 2n),
          actualCostAtoms: 10n,
        })),
      );

      const escRes = await qg.reserve({
        organizationId: orgId,
        requestId: "ksl-esc-unbound",
        maxEstAtoms: 100n,
      });
      expect(escRes.status).toBe("OK");
      expect((await qg.inspectOrgState(orgId))?.holdsCount).toBe(1);

      const rejEscrow = await qg.topUpHold(orgId, "ksl-esc-unbound", 50n, {
        spendLimitAtoms: 200n,
      });
      expect(rejEscrow).toEqual({ status: "REJECT", reason: "KEY_UNHYDRATED" });
      await qg.releaseHold(orgId, "ksl-esc-unbound");
      await qg.releaseAllEscrowLeases?.();

      const mem = createMemoryQuotaGuard();
      await mem.hydrateOrg(makeOrgSnap(orgId, 10_000n, 1n));
      expect(
        (await mem.reserve({ organizationId: orgId, requestId: "mem-unbound", maxEstAtoms: 100n }))
          .status,
      ).toBe("OK");
      expect(await mem.topUpHold(orgId, "mem-unbound", 50n, { spendLimitAtoms: 200n })).toEqual({
        status: "REJECT",
        reason: "KEY_UNHYDRATED",
      });
    } finally {
      await qg.close();
    }
  });

  test("P1-4: minBalanceAtoms pre-hold invariant av - res >= max(mbal, amount) is consistent across RESERVE, RESERVE_BATCH, TOP_UP_HOLD, SHRINK_ESCROW_LEASE, and MemoryQuotaGuard", async () => {
    const prefix = "stg_m3b_mbal";
    const directQg = createRedisQuotaGuard(redisUrl, {
      keyPrefix: prefix,
      defaultGwId: "gw-mb",
      enableEscrowLeases: false,
    });
    const memQg = createMemoryQuotaGuard();
    try {
      const checkGuard = async (qg: QuotaGuard, tag: string) => {
        const orgId = nextOrgId();
        await qg.hydrateOrg(makeOrgSnap(orgId, 500n, 1n));

        const r1 = await qg.reserve({
          organizationId: orgId,
          requestId: `${tag}-h1`,
          maxEstAtoms: 100n,
          minBalanceAtoms: 100n,
        });
        expect(r1.status).toBe("OK");

        expect(await qg.topUpHold(orgId, `${tag}-h1`, 50n, { minBalanceAtoms: 450n })).toEqual({
          status: "REJECT",
          reason: "INSUFFICIENT_BALANCE",
        });
        expect(await qg.topUpHold(orgId, `${tag}-h1`, 401n, { minBalanceAtoms: 100n })).toEqual({
          status: "REJECT",
          reason: "INSUFFICIENT_BALANCE",
        });
        expect(await qg.topUpHold(orgId, `${tag}-h1`, 350n, { minBalanceAtoms: 100n })).toEqual({
          status: "OK",
          newHoldAtoms: 450n,
        });

        await qg.releaseHold(orgId, `${tag}-h1`);

        const batchRes = await Promise.all([
          qg.reserve({
            organizationId: orgId,
            requestId: `${tag}-b1`,
            maxEstAtoms: 100n,
            minBalanceAtoms: 100n,
          }),
          qg.reserve({
            organizationId: orgId,
            requestId: `${tag}-b2`,
            maxEstAtoms: 350n,
            minBalanceAtoms: 100n,
          }),
        ]);
        expect(batchRes[0]?.status).toBe("OK");
        expect(batchRes[1]?.status).toBe("OK");
        await qg.releaseHold(orgId, `${tag}-b1`);
        await qg.releaseHold(orgId, `${tag}-b2`);
      };

      await checkGuard(directQg, "redis");
      await checkGuard(memQg, "mem");

      const escQg = createRedisQuotaGuard(redisUrl, {
        keyPrefix: `${prefix}_esc`,
        defaultGwId: "gw-mb-esc",
        escrowWarmupCount: 4,
        escrowIdleReleaseMs: 30_000,
      });
      try {
        const orgId = nextOrgId();
        await escQg.hydrateOrg(makeOrgSnap(orgId, 100_000n, 1n));
        const warmIds = Array.from({ length: 4 }, (_, i) => `mbw-${i}`);
        for (const requestId of warmIds) {
          expect(
            (await escQg.reserve({ organizationId: orgId, requestId, maxEstAtoms: 10n })).status,
          ).toBe("OK");
        }
        await escQg.syncSettleBatch(
          warmIds.map((requestId) => ({
            organizationId: orgId,
            requestId,
            orgBalance: makeOrgSnap(orgId, 50_000n, 2n),
            actualCostAtoms: 10n,
          })),
        );
        const hEsc = await escQg.reserve({
          organizationId: orgId,
          requestId: "mb-esc-1",
          maxEstAtoms: 10n,
        });
        expect(hEsc.status).toBe("OK");
        const st = await escQg.inspectOrgState(orgId);
        const unreserved = st!.availAtoms - st!.reservedAtoms;

        expect(
          await escQg.topUpHold(orgId, "mb-esc-1", 10_000n, {
            minBalanceAtoms: unreserved + 1n,
          }),
        ).toEqual({ status: "REJECT", reason: "INSUFFICIENT_BALANCE" });

        expect(
          await escQg.topUpHold(orgId, "mb-esc-1", unreserved - 1_000n, {
            minBalanceAtoms: 2_000n,
          }),
        ).toEqual({ status: "OK", newHoldAtoms: 10n + unreserved - 1_000n });

        await escQg.releaseHold(orgId, "mb-esc-1");
        await escQg.releaseAllEscrowLeases?.();
      } finally {
        await escQg.close();
      }
    } finally {
      await directQg.close();
      await memQg.close();
    }
  });

  test("P1-5: createRedisEdgeIpGuard hydrates all blocked IPs via ZSET without SCAN drops and avoids duplicate listeners across reconnects", async () => {
    const prefix = "stg_m3b_edge";
    const guardA = createRedisEdgeIpGuard(redisUrl, { keyPrefix: prefix });
    const guardB = createRedisEdgeIpGuard(redisUrl, { keyPrefix: prefix });
    try {
      for (let i = 0; i < 60; i++) {
        await rawRedis!.send("SET", [`${prefix}:noise:${i}`, "1", "EX", 60]);
      }
      const blockedIps = ["203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4"];
      for (const ip of blockedIps) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const rec = await guardA.recordAuthFailure(ip, { failLimit: 2, blockSec: 60 });
          expect(rec.blocked).toBe(attempt === 1);
        }
      }

      const zcard = Number(await rawRedis!.send("ZCARD", [`${prefix}:edge:authblocks`]));
      expect(zcard).toBe(blockedIps.length);

      await guardB.checkBeforeAuth("203.0.113.250", { ipRpmLimit: 0 });
      await waitFor(async () => {
        const numsub = (await rawRedis!.send("PUBSUB", [
          "NUMSUB",
          `${prefix}:edge:blocked`,
        ])) as unknown[];
        return Number(numsub[1] ?? 0) >= 1 ? true : null;
      }, 2_000);
      await Bun.sleep(50);

      for (const ip of blockedIps) {
        const chk = await guardB.checkBeforeAuth(ip, { ipRpmLimit: 0 });
        expect(chk.allowed).toBe(false);
        if (!chk.allowed) expect(chk.reason).toBe("ip_auth_blocked");
      }
    } finally {
      await guardA.close();
      await guardB.close();
    }

    const subClients: MockSubClient[] = [];
    const commands: string[] = [];
    const fakeMain = {
      connected: true,
      connect: async () => undefined,
      close: () => undefined,
      send: async (cmd: string) => {
        commands.push(cmd);
        if (cmd === "TIME") return [String(Math.floor(Date.now() / 1000)), "0"];
        if (cmd === "ZRANGEBYSCORE") return ["198.51.100.77", String(Date.now() + 30_000)];
        if (cmd === "PTTL") return -2;
        return null;
      },
    } as unknown as RedisClient;

    const reconnectGuard = createRedisEdgeIpGuard(fakeMain, {
      keyPrefix: "stg_edge_rc",
      duplicateSubClient: async () => {
        const c = createMockSubClient();
        subClients.push(c);
        return c as unknown as RedisClient;
      },
    });
    try {
      for (let cycle = 0; cycle < 3; cycle++) {
        await reconnectGuard.checkBeforeAuth("198.51.100.1", { ipRpmLimit: 0 });
        await Bun.sleep(10);
        if (cycle < 2) {
          const active = subClients[cycle]!;
          active.onclose?.();
          expect(active.closed).toBe(true);
        }
      }
      expect(subClients).toHaveLength(3);
      expect(subClients.every((c) => c.subscribeCalls === 1)).toBe(true);
      expect(commands).not.toContain("SCAN");
      expect(commands).toContain("ZRANGEBYSCORE");

      const hydrated = await reconnectGuard.checkBeforeAuth("198.51.100.77", { ipRpmLimit: 0 });
      expect(hydrated.allowed).toBe(false);
    } finally {
      await reconnectGuard.close();
    }
  });

  test("P1-6a: execSyncSettleEscrow .catch invokes ensureIdleTimer so invalidated draining leases are never stranded", async () => {
    let idleTimerCalls = 0;
    const lease: EscrowLease = {
      leaseId: "esc:test:1",
      leaseKey: `${ORG_A}\0\0`,
      orgId: ORG_A,
      apiKeyId: "",
      windowKey: "",
      windowEndMs: 0,
      gwId: "gw-1",
      minBal: 0n,
      orgMaxConc: 0,
      localMaxConc: 0,
      spendLimitAtoms: null,
      targetAtoms: 1_000n,
      keyHashes: new Set(),
      pendingOps: new Set(),
      redisReservedAtoms: 1_000n,
      remainingAtoms: 900n,
      inFlightAtoms: 100n,
      inFlightCount: 1,
      balanceVersion: 1n,
      configEpoch: 1,
      orgNextExpiryMs: 0,
      localExpiresAtMs: Date.now() + 10_000,
      lastActivityMs: Date.now(),
      invalidated: false,
      releasing: false,
      gone: false,
      releasePromise: null,
    };
    const activeLeases = new Map([[lease.leaseKey, lease]]);
    const drainingLeases = new Set<EscrowLease>();
    const localHolds = new Map([
      [
        "req-strand-1",
        {
          lease,
          orgId: ORG_A,
          requestId: "req-strand-1",
          holdAtoms: 100n,
          expiresAtMs: Date.now() + 10_000,
        },
      ],
    ]);
    const ctx: EscrowOpsCtx = {
      prefix: "stg",
      leaseTtlMs: 10_000,
      settleRunLua: async () => {
        throw new Error("redis_timeout");
      },
      settleLuaFlag: async () => true,
      orgKeys: (id) => [
        `stg:quota:org:${id}`,
        `stg:holds:meta:${id}`,
        `stg:holds:exp:${id}`,
        "stg:holds:active_orgs",
      ],
      activeLeases,
      drainingLeases,
      localHolds,
      trackPendingOp: (_l, p) => p,
      releaseLeaseInRedis: async () => undefined,
      shrinkUnusedLeaseAtoms: async () => undefined,
      ensureIdleTimer: () => {
        idleTimerCalls += 1;
      },
      maybeStopIdleTimer: () => undefined,
    };

    const p = execSyncSettleEscrow(ctx, ORG_A, [
      {
        idx: 0,
        req: {
          organizationId: ORG_A,
          requestId: "req-strand-1",
          orgBalance: makeOrgSnap(ORG_A, 9_900n, 2n),
          actualCostAtoms: 50n,
        },
      },
    ]);
    expect(p).not.toBeNull();
    await expect(p!).rejects.toThrow("redis_timeout");
    expect(lease.invalidated).toBe(true);
    expect(drainingLeases.has(lease)).toBe(true);
    expect(idleTimerCalls).toBe(1);
  });
});
