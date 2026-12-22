import { describe, expect, test } from "bun:test";
import { MAX_LUA_SAFE_ATOMS } from "@gateway/kernel";
import type { SQL } from "bun";
import {
  BILLING_LUA_SCRIPTS,
  BillingError,
  type HydratedKeySpend,
  type HydratedOrgBalance,
  type QuotaGuard,
  computeSpendWindowKey,
  createMemoryQuotaGuard,
  createSettlementBatcher,
  inferWindowFromKey,
  windowExpireAtEpochSec,
} from "../index.ts";

const ORG_A = "00000000-0000-7000-8000-000000000001";
const KEY_1 = "00000000-0000-7000-8000-000000000011";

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

function makeKeySnap(overrides: Partial<HydratedKeySpend> = {}): HydratedKeySpend {
  return {
    apiKeyId: KEY_1,
    windowKey: "2026-05-15",
    currency: "USD",
    spentAtoms: 0n,
    spendVersion: 1n,
    ...overrides,
  };
}

describe("spend window key helpers", () => {
  test("computeSpendWindowKey formats DAILY, MONTHLY, and LIFETIME in UTC", () => {
    const ts = Date.UTC(2026, 4, 15, 23, 59, 59, 999);
    expect(computeSpendWindowKey("DAILY", ts)).toBe("2026-05-15");
    expect(computeSpendWindowKey("MONTHLY", ts)).toBe("2026-05");
    expect(computeSpendWindowKey("LIFETIME", ts)).toBe("LIFETIME");
    expect(computeSpendWindowKey("DAILY", ts + 1)).toBe("2026-05-16");
    expect(() => computeSpendWindowKey("DAILY", Number.NaN)).toThrow(RangeError);
  });

  test("windowExpireAtEpochSec computes exact windowEnd + 48h and validates calendar dates", () => {
    expect(windowExpireAtEpochSec("LIFETIME", "LIFETIME")).toBe(0);
    expect(() => windowExpireAtEpochSec("LIFETIME", "2026-05-15")).toThrow(RangeError);

    const dayExp = windowExpireAtEpochSec("DAILY", "2026-05-15");
    expect(dayExp).toBe(Date.UTC(2026, 4, 16) / 1000 + 48 * 3600);

    const leapExp = windowExpireAtEpochSec("DAILY", "2024-02-29");
    expect(leapExp).toBe(Date.UTC(2024, 2, 1) / 1000 + 48 * 3600);
    expect(() => windowExpireAtEpochSec("DAILY", "2025-02-29")).toThrow(RangeError);
    expect(() => windowExpireAtEpochSec("DAILY", "2026-04-31")).toThrow(RangeError);

    const decExp = windowExpireAtEpochSec("MONTHLY", "2026-12");
    expect(decExp).toBe(Date.UTC(2027, 0, 1) / 1000 + 48 * 3600);
    expect(() => windowExpireAtEpochSec("MONTHLY", "2026-13")).toThrow(RangeError);

    expect(inferWindowFromKey("LIFETIME")).toBe("LIFETIME");
    expect(inferWindowFromKey("2026-05-15")).toBe("DAILY");
    expect(inferWindowFromKey("2026-05")).toBe("MONTHLY");
    expect(inferWindowFromKey("invalid")).toBeUndefined();
  });
});

describe("BILLING_LUA_SCRIPTS integrity", () => {
  test("all 9 Lua scripts have valid sha1 digests and zero Lua comments", () => {
    const names = [
      "RESERVE",
      "RENEW_HOLD",
      "RELEASE_HOLD",
      "SYNC_SETTLE",
      "HYDRATE_IF_NEWER",
      "HYDRATE_KEY_IF_NEWER",
      "HYDRATE_MEMBER_IF_NEWER",
      "SYNC_MEMBER_ALLOCATION",
      "SWEEP_EXPIRED",
    ] as const;
    for (const name of names) {
      const def = BILLING_LUA_SCRIPTS[name];
      expect(def.name).toBe(name);
      expect(def.sha1).toMatch(/^[0-9a-f]{40}$/);
      expect(def.source).not.toContain("--");
    }
  });
});

describe("MemoryQuotaGuard", () => {
  test("enforces CACHE_MISS, balance/minBalance, FROZEN_DEBT, DUPLICATE_REQUEST, KEY_REVOKED, and configEpoch", async () => {
    let now = 1_700_000_000_000;
    const qg = createMemoryQuotaGuard({ now: () => now, defaultGwId: "gw-1" });

    expect(await qg.ping()).toBe(true);
    expect(await qg.getConfigEpoch()).toBe(0);
    expect(await qg.publishConfigEpoch()).toBe(1);
    expect(await qg.getConfigEpoch()).toBe(1);

    const miss = await qg.reserve({ organizationId: ORG_A, requestId: "req-1", maxEstAtoms: 100n });
    expect(miss).toEqual({ status: "CACHE_MISS", nowMs: now, configEpoch: 1 });

    expect(await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 500n, balanceVersion: 2n }))).toBe(
      true,
    );

    const minBalRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "req-min",
      maxEstAtoms: 100n,
      minBalanceAtoms: 600n,
    });
    expect(minBalRej).toEqual({
      status: "REJECT",
      reason: "INSUFFICIENT_BALANCE",
      nowMs: now,
      configEpoch: 1,
    });

    const ok = await qg.reserve({
      organizationId: ORG_A,
      requestId: "req-1",
      maxEstAtoms: 300n,
      ttlMs: 5_000,
    });
    expect(ok.status).toBe("OK");
    if (ok.status === "OK") {
      expect(ok.lease.holdAtoms).toBe(300n);
      expect(ok.lease.balanceVersion).toBe(2n);
      expect(ok.lease.expiresAtMs).toBe(now + 5_000);
    }

    const dup = await qg.reserve({ organizationId: ORG_A, requestId: "req-1", maxEstAtoms: 10n });
    expect(dup.status === "REJECT" && dup.reason).toBe("DUPLICATE_REQUEST");

    const over = await qg.reserve({ organizationId: ORG_A, requestId: "req-2", maxEstAtoms: 201n });
    expect(over.status === "REJECT" && over.reason).toBe("INSUFFICIENT_BALANCE");

    await qg.revokeKeyTombstone("hash-1", 10);
    expect(await qg.isKeyRevoked("hash-1")).toBe(true);
    const revRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "req-rev",
      keyHash: "hash-1",
      maxEstAtoms: 1n,
    });
    expect(revRej.status === "REJECT" && revRej.reason).toBe("KEY_REVOKED");
    now += 10_001;
    expect(await qg.isKeyRevoked("hash-1")).toBe(false);

    expect(
      await qg.syncBalance(
        makeOrgSnap({
          cashAtoms: -10n,
          exactAvailAtoms: 0n,
          balanceVersion: 3n,
          frozenDebt: true,
        }),
      ),
    ).toBe(true);
    const frz = await qg.reserve({ organizationId: ORG_A, requestId: "req-f", maxEstAtoms: 0n });
    expect(frz.status === "REJECT" && frz.reason).toBe("FROZEN_DEBT");
    await qg.close();
  });

  test("renews holds, releases idempotently without underflow, and prunes expired holds on reserve", async () => {
    let now = 1_700_000_000_000;
    const qg = createMemoryQuotaGuard({ now: () => now, defaultHoldTtlMs: 1_000 });
    await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 1_000n, balanceVersion: 1n }));

    const r1 = await qg.reserve({ organizationId: ORG_A, requestId: "h-1", maxEstAtoms: 600n });
    expect(r1.status).toBe("OK");
    expect(await qg.listActiveHoldOrgs()).toEqual([ORG_A]);

    now += 800;
    expect(await qg.renewHold(ORG_A, "h-1", 2_000)).toBe(true);
    expect(await qg.renewHold(ORG_A, "missing", 2_000)).toBe(false);

    now += 500;
    const r2 = await qg.reserve({ organizationId: ORG_A, requestId: "h-2", maxEstAtoms: 500n });
    expect(r2.status === "REJECT" && r2.reason).toBe("INSUFFICIENT_BALANCE");

    now += 2_000;
    const r3 = await qg.reserve({ organizationId: ORG_A, requestId: "h-3", maxEstAtoms: 900n });
    expect(r3.status).toBe("OK");
    const stAfterPrune = await qg.inspectOrgState(ORG_A);
    expect(stAfterPrune?.reservedAtoms).toBe(900n);
    expect(stAfterPrune?.inflight).toBe(1);
    expect(stAfterPrune?.holdsCount).toBe(1);

    expect(await qg.releaseHold(ORG_A, "h-3")).toBe(true);
    expect(await qg.releaseHold(ORG_A, "h-3")).toBe(false);
    const stZero = await qg.inspectOrgState(ORG_A);
    expect(stZero?.reservedAtoms).toBe(0n);
    expect(stZero?.inflight).toBe(0);
    expect(stZero?.holdsCount).toBe(0);
    expect(await qg.listActiveHoldOrgs()).toEqual([]);
  });

  test("enforces concurrency, RPM, TPM sliding windows, and key spend limits with cross-midnight windowKey binding", async () => {
    let now = Date.UTC(2026, 4, 15, 23, 59, 50);
    const qg = createMemoryQuotaGuard({ now: () => now, defaultGwId: "gw-1" });
    await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 10_000n, balanceVersion: 1n }));

    const keyMiss = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-1",
      apiKeyId: KEY_1,
      maxEstAtoms: 400n,
      spendLimitAtoms: 500n,
      spendLimitWindow: "DAILY",
    });
    expect(keyMiss).toEqual({
      status: "KEY_CACHE_MISS",
      windowKey: "2026-05-15",
      nowMs: now,
      configEpoch: 0,
    });

    await qg.hydrateKey(makeKeySnap({ windowKey: "2026-05-15", spentAtoms: 0n, spendVersion: 1n }));

    const r1 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-1",
      apiKeyId: KEY_1,
      maxEstAtoms: 400n,
      spendLimitAtoms: 500n,
      spendLimitWindow: "DAILY",
      orgMaxConcurrency: 2,
      keyMaxConcurrency: 1,
      rpmLimit: 2,
      tpmLimit: 1_000n,
      estTokens: 600n,
    });
    expect(r1.status).toBe("OK");
    expect(r1.status === "OK" && r1.lease.spendWindowKey).toBe("2026-05-15");

    const keyConcRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-conc",
      apiKeyId: KEY_1,
      maxEstAtoms: 50n,
      keyMaxConcurrency: 1,
    });
    expect(keyConcRej.status === "REJECT" && keyConcRej.reason).toBe("KEY_CONCURRENCY_LIMIT");

    const orgConcRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "o-conc",
      maxEstAtoms: 50n,
      orgMaxConcurrency: 1,
    });
    expect(orgConcRej.status === "REJECT" && orgConcRej.reason).toBe("ORG_CONCURRENCY_LIMIT");

    const spendRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-over",
      apiKeyId: KEY_1,
      maxEstAtoms: 101n,
      spendLimitAtoms: 500n,
      spendLimitWindow: "DAILY",
    });
    expect(spendRej.status === "REJECT" && spendRej.reason).toBe("KEY_SPEND_LIMIT_EXCEEDED");

    const tpmRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-tpm",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      tpmLimit: 1_000n,
      estTokens: 401n,
    });
    expect(tpmRej.status === "REJECT" && tpmRej.reason).toBe("RATE_LIMIT_TPM");

    const r2 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-rpm2",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 2,
    });
    expect(r2.status).toBe("OK");
    const rpmRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-rpm3",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 2,
    });
    expect(rpmRej.status === "REJECT" && rpmRej.reason).toBe("RATE_LIMIT_RPM");
    await qg.releaseHold(ORG_A, "k-rpm2");

    now = Date.UTC(2026, 4, 16, 0, 0, 5);
    const settled = await qg.syncSettle({
      organizationId: ORG_A,
      requestId: "k-1",
      orgBalance: makeOrgSnap({
        exactAvailAtoms: 9_650n,
        cashAtoms: 9_650n,
        balanceVersion: 2n,
        hydratedAsOfMs: now,
      }),
      keySpend: makeKeySnap({ windowKey: "2026-05-15", spentAtoms: 350n, spendVersion: 2n }),
      keySpendWindow: "DAILY",
    });
    expect(settled).toEqual({ released: true, orgUpdated: true, keyUpdated: true });
    expect(await qg.inspectKeySpend(KEY_1, "2026-05-15")).toEqual({
      apiKeyId: KEY_1,
      windowKey: "2026-05-15",
      spentAtoms: 350n,
      reservedAtoms: 0n,
      spendVersion: 2n,
    });

    const zeroLimitRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "k-zero",
      apiKeyId: KEY_1,
      maxEstAtoms: 1n,
      spendLimitAtoms: 0n,
      spendLimitWindow: "DAILY",
      windowKey: "2026-05-15",
    });
    expect(zeroLimitRej.status === "REJECT" && zeroLimitRej.reason).toBe(
      "KEY_SPEND_LIMIT_EXCEEDED",
    );
  });

  test("preserves monotonic balanceVersion & hydratedAsOfMs without clobbering active holds", async () => {
    let now = 1_700_000_000_000;
    const qg = createMemoryQuotaGuard({ now: () => now });
    await qg.hydrateOrg(
      makeOrgSnap({
        exactAvailAtoms: 1_000n,
        balanceVersion: 5n,
        hydratedAsOfMs: now,
        nextExpiryMs: now + 500,
      }),
    );
    const hold = await qg.reserve({ organizationId: ORG_A, requestId: "keep", maxEstAtoms: 200n });
    expect(hold.status).toBe("OK");

    expect(
      await qg.syncBalance(
        makeOrgSnap({ exactAvailAtoms: 9_999n, balanceVersion: 4n, hydratedAsOfMs: now + 10_000 }),
      ),
    ).toBe(false);
    expect(
      await qg.syncBalance(
        makeOrgSnap({ exactAvailAtoms: 9_999n, balanceVersion: 5n, hydratedAsOfMs: now }),
      ),
    ).toBe(false);

    now += 600;
    const stale = await qg.reserve({ organizationId: ORG_A, requestId: "r-st", maxEstAtoms: 10n });
    expect(stale).toEqual({ status: "STALE_EXPIRY", nowMs: now, configEpoch: 0 });

    expect(
      await qg.hydrateOrg(
        makeOrgSnap({
          exactAvailAtoms: 400n,
          balanceVersion: 5n,
          hydratedAsOfMs: now,
          nextExpiryMs: 0,
        }),
      ),
    ).toBe(true);
    const st = await qg.inspectOrgState(ORG_A);
    expect(st?.availAtoms).toBe(400n);
    expect(st?.reservedAtoms).toBe(200n);
    expect(st?.inflight).toBe(1);
    expect(st?.nextExpiryMs).toBe(0);
  });

  test("sweeps dead-gateway and expired holds while sparing live gateways, and rejects unsafe inputs", async () => {
    let now = 1_700_000_000_000;
    const qg = createMemoryQuotaGuard({ now: () => now });
    await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 1_000n, balanceVersion: 1n }));
    await qg.heartbeat("gw-alive", 15);

    expect(
      (
        await qg.reserve({
          organizationId: ORG_A,
          requestId: "alive-req",
          maxEstAtoms: 100n,
          gwId: "gw-alive",
          ttlMs: 30_000,
        })
      ).status,
    ).toBe("OK");
    expect(
      (
        await qg.reserve({
          organizationId: ORG_A,
          requestId: "dead-req",
          maxEstAtoms: 250n,
          gwId: "gw-dead",
          ttlMs: 30_000,
        })
      ).status,
    ).toBe("OK");
    expect(
      (
        await qg.reserve({
          organizationId: ORG_A,
          requestId: "exp-req",
          maxEstAtoms: 150n,
          gwId: "gw-alive",
          ttlMs: 500,
        })
      ).status,
    ).toBe("OK");

    now += 1_000;
    const sweptEarly = await qg.sweepOrphanHolds();
    expect(sweptEarly).toEqual({ orgsScanned: 1, holdsSwept: 1 });
    const midSt = await qg.inspectOrgState(ORG_A);
    expect(midSt?.reservedAtoms).toBe(350n);
    expect(midSt?.holdsCount).toBe(2);

    now += 14_500;
    await qg.heartbeat("gw-alive", 15);
    const sweptDead = await qg.sweepOrphanHolds();
    expect(sweptDead).toEqual({ orgsScanned: 1, holdsSwept: 1 });
    const st = await qg.inspectOrgState(ORG_A);
    expect(st?.reservedAtoms).toBe(100n);
    expect(st?.holdsCount).toBe(1);
    expect(st?.inflight).toBe(1);

    expect(await qg.releaseHold(ORG_A, "dead-req")).toBe(false);
    expect(await qg.releaseHold(ORG_A, "alive-req")).toBe(true);
    expect((await qg.inspectOrgState(ORG_A))?.reservedAtoms).toBe(0n);

    await expect(
      qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: MAX_LUA_SAFE_ATOMS + 1n })),
    ).rejects.toThrow(BillingError);
    await expect(
      qg.reserve({ organizationId: "bad|org", requestId: "r-bad", maxEstAtoms: 1n }),
    ).rejects.toThrow(BillingError);
  });

  test("C2: syncSettleBatch isolates bad item so healthy siblings still release holds", async () => {
    const now = 1_700_000_000_000;
    const qg = createMemoryQuotaGuard({ now: () => now });
    await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 1_000n, balanceVersion: 1n }));
    expect(
      (await qg.reserve({ organizationId: ORG_A, requestId: "ok-1", maxEstAtoms: 100n })).status,
    ).toBe("OK");
    expect(
      (await qg.reserve({ organizationId: ORG_A, requestId: "ok-2", maxEstAtoms: 200n })).status,
    ).toBe("OK");

    await expect(
      qg.syncSettleBatch([
        {
          organizationId: ORG_A,
          requestId: "ok-1",
          orgBalance: makeOrgSnap({ exactAvailAtoms: 900n, balanceVersion: 2n }),
        },
        {
          organizationId: ORG_A,
          requestId: "bad-item",
          orgBalance: makeOrgSnap({ exactAvailAtoms: MAX_LUA_SAFE_ATOMS + 1n, balanceVersion: 3n }),
        },
        {
          organizationId: ORG_A,
          requestId: "ok-2",
          orgBalance: makeOrgSnap({ exactAvailAtoms: 700n, balanceVersion: 4n }),
        },
      ]),
    ).rejects.toThrow(BillingError);

    const st = await qg.inspectOrgState(ORG_A);
    expect(st?.reservedAtoms).toBe(0n);
    expect(st?.holdsCount).toBe(0);
    expect(st?.availAtoms).toBe(700n);
  });

  test("M4: MemoryQuotaGuard prunes expired rpm, tpm, keySpend, and revoked entries on sweep", async () => {
    let now = Date.UTC(2026, 4, 15, 12, 0, 0);
    const qg = createMemoryQuotaGuard({ now: () => now });
    await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 10_000n, balanceVersion: 1n }));
    await qg.hydrateKey(
      makeKeySnap({ windowKey: "2026-05-15", spentAtoms: 10n, spendVersion: 1n }),
    );
    await qg.revokeKeyTombstone("old-hash", 5);
    const res = await qg.reserve({
      organizationId: ORG_A,
      requestId: "prune-1",
      apiKeyId: KEY_1,
      maxEstAtoms: 50n,
      rpmLimit: 10,
      tpmLimit: 10_000n,
      estTokens: 100n,
      spendLimitAtoms: 1_000n,
      spendLimitWindow: "DAILY",
    });
    expect(res.status).toBe("OK");
    await qg.releaseHold(ORG_A, "prune-1");

    now = Date.UTC(2026, 4, 19, 0, 0, 0);
    await qg.sweepOrphanHolds();
    expect(await qg.isKeyRevoked("old-hash")).toBe(false);
    expect(await qg.inspectKeySpend(KEY_1, "2026-05-15")).toBeNull();
  });

  test("C2: settlementBatcher resolves PG-committed items even if post-commit Redis sync fails", async () => {
    const fakeTx = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?");
        if (q.includes("AS now_iso")) return [{ now_iso: "2026-12-21T00:00:00.000000Z" }];
        if (q.includes("FROM public.wallets WHERE organization_id")) {
          return [
            {
              organization_id: ORG_A,
              currency: "USD",
              cash_atoms: "1000",
              balance_version: "1",
              frozen_debt: false,
            },
          ];
        }
        if (q.includes("INSERT INTO public.usage_charges")) return [{ id: "chg-1" }];
        if (q.includes("WITH eff AS")) {
          return [
            {
              organization_id: ORG_A,
              currency: "USD",
              cash_atoms: "900",
              balance_version: "2",
              frozen_debt: false,
              hydrated_as_of_ms: "1700000000000",
              grant_atoms: "0",
              sub_atoms: "0",
              next_expiry_ms: "0",
            },
          ];
        }
        return [];
      },
      { array: (v: unknown) => v, json: (v: unknown) => v },
    );
    const fakeDb = {
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    } as unknown as SQL;
    const failingQg = {
      syncSettleBatch: async () => {
        throw new Error("redis_down_after_pg_commit");
      },
      releaseHold: async () => {
        throw new Error("redis_down");
      },
    } as unknown as QuotaGuard;

    const batcher = createSettlementBatcher(fakeDb, failingQg, { lowLoadFlushMs: 1 });
    const itemRes = await batcher.submit({
      requestId: "01960000-0000-7000-8000-000000000099",
      organizationId: ORG_A,
      modelId: "01960000-0000-7000-8000-000000000055",
      operation: "chat",
      status: "SETTLED",
      customerCurrency: "USD",
      customerCostAtoms: 100n,
    });
    await batcher.drain();
    expect(itemRes.status).toBe("COMMITTED");
    expect(itemRes.cashDeductedAtoms).toBe(100n);
  });

  test("enforces member sub-quota cache miss, budget cap, release, expiry, revocation, and monotonic syncSettle", async () => {
    let now = 1_700_000_000_000;
    const memberId = "01960000-0000-7000-8000-000000000077";
    const qg = createMemoryQuotaGuard({ now: () => now, defaultGwId: "gw-1" });
    await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 10_000n, balanceVersion: 1n }));

    const miss = await qg.reserve({
      organizationId: ORG_A,
      requestId: "m-1",
      maxEstAtoms: 60n,
      memberUserId: memberId,
    });
    expect(miss).toEqual({
      status: "MEMBER_CACHE_MISS",
      memberUserId: memberId,
      nowMs: now,
      configEpoch: 0,
    });

    expect(
      await qg.hydrateMemberAllocation({
        organizationId: ORG_A,
        userId: memberId,
        currency: "USD",
        allocatedAtoms: 100n,
        spentAtoms: 0n,
        allocationVersion: 1n,
        expiresAtMs: now + 5_000,
        revoked: false,
      }),
    ).toBe(true);

    const ok = await qg.reserve({
      organizationId: ORG_A,
      requestId: "m-1",
      maxEstAtoms: 60n,
      memberUserId: memberId,
    });
    expect(ok.status).toBe("OK");
    expect((await qg.inspectMemberAllocation(ORG_A, memberId))?.reservedAtoms).toBe(60n);

    const over = await qg.reserve({
      organizationId: ORG_A,
      requestId: "m-2",
      maxEstAtoms: 50n,
      memberUserId: memberId,
    });
    expect(over.status === "REJECT" && over.reason).toBe("MEMBER_ALLOCATION_EXCEEDED");

    const settled = await qg.syncSettle({
      organizationId: ORG_A,
      requestId: "m-1",
      orgBalance: makeOrgSnap({
        exactAvailAtoms: 9_940n,
        cashAtoms: 9_940n,
        balanceVersion: 2n,
        hydratedAsOfMs: now,
      }),
      memberAllocation: {
        organizationId: ORG_A,
        userId: memberId,
        currency: "USD",
        allocatedAtoms: 100n,
        spentAtoms: 60n,
        allocationVersion: 2n,
        expiresAtMs: now + 5_000,
        revoked: false,
      },
    });
    expect(settled).toEqual({
      released: true,
      orgUpdated: true,
      keyUpdated: false,
      memberUpdated: true,
    });
    expect(await qg.inspectMemberAllocation(ORG_A, memberId)).toEqual({
      organizationId: ORG_A,
      userId: memberId,
      allocatedAtoms: 100n,
      spentAtoms: 60n,
      reservedAtoms: 0n,
      allocationVersion: 2n,
      expiresAtMs: now + 5_000,
      revoked: false,
    });

    now += 6_000;
    const expired = await qg.reserve({
      organizationId: ORG_A,
      requestId: "m-exp",
      maxEstAtoms: 10n,
      memberUserId: memberId,
    });
    expect(expired.status === "REJECT" && expired.reason).toBe("MEMBER_ALLOCATION_EXCEEDED");

    expect(
      await qg.syncMemberAllocation({
        organizationId: ORG_A,
        userId: memberId,
        currency: "USD",
        allocatedAtoms: 100n,
        spentAtoms: 60n,
        allocationVersion: 3n,
        expiresAtMs: 0,
        revoked: true,
      }),
    ).toBe(true);
    const rev = await qg.reserve({
      organizationId: ORG_A,
      requestId: "m-rev",
      maxEstAtoms: 10n,
      memberUserId: memberId,
    });
    expect(rev.status === "REJECT" && rev.reason).toBe("MEMBER_ALLOCATION_EXCEEDED");
  });

  test("symptom: topUpHold fails closed on unhydrated org, key spend limit, member allocation, or insufficient balance", async () => {
    const now = 1_700_000_000_000;
    const memberId = "01960000-0000-7000-8000-000000000088";
    const keyId = "01960000-0000-7000-8000-000000000089";
    const qg = createMemoryQuotaGuard({ now: () => now, defaultGwId: "gw-1" });

    expect(await qg.topUpHold(ORG_A, "req-missing", 50n)).toEqual({
      status: "REJECT",
      reason: "ORG_UNHYDRATED",
    });

    await qg.hydrateOrg(makeOrgSnap({ exactAvailAtoms: 500n, balanceVersion: 1n }));
    expect(await qg.topUpHold(ORG_A, "req-missing", 50n)).toEqual({
      status: "REJECT",
      reason: "HOLD_NOT_FOUND",
    });

    await qg.hydrateKey({
      apiKeyId: keyId,
      windowKey: "LIFETIME",
      currency: "USD",
      spentAtoms: 0n,
      spendVersion: 1n,
    });
    await qg.hydrateMemberAllocation({
      organizationId: ORG_A,
      userId: memberId,
      currency: "USD",
      allocatedAtoms: 300n,
      spentAtoms: 0n,
      allocationVersion: 1n,
      expiresAtMs: 0,
      revoked: false,
    });

    const reserved = await qg.reserve({
      organizationId: ORG_A,
      requestId: "req-fb",
      maxEstAtoms: 100n,
      apiKeyId: keyId,
      spendLimitAtoms: 250n,
      spendLimitWindow: "LIFETIME",
      windowKey: "LIFETIME",
      memberUserId: memberId,
    });
    expect(reserved.status).toBe("OK");

    expect(
      await qg.topUpHold(ORG_A, "req-fb", 350n, { minBalanceAtoms: 100n, spendLimitAtoms: 1000n }),
    ).toEqual({
      status: "REJECT",
      reason: "INSUFFICIENT_BALANCE",
    });

    expect(
      await qg.topUpHold(ORG_A, "req-fb", 200n, { minBalanceAtoms: 0n, spendLimitAtoms: 250n }),
    ).toEqual({
      status: "REJECT",
      reason: "KEY_SPEND_LIMIT_EXCEEDED",
    });

    expect(
      await qg.topUpHold(ORG_A, "req-fb", 250n, { minBalanceAtoms: 0n, spendLimitAtoms: 500n }),
    ).toEqual({
      status: "REJECT",
      reason: "MEMBER_ALLOCATION_EXCEEDED",
    });

    expect(
      await qg.topUpHold(ORG_A, "req-fb", 150n, { minBalanceAtoms: 0n, spendLimitAtoms: 250n }),
    ).toEqual({
      status: "OK",
      newHoldAtoms: 250n,
    });
    expect((await qg.inspectOrgState(ORG_A))?.reservedAtoms).toBe(250n);
    expect((await qg.inspectKeySpend(keyId, "LIFETIME"))?.reservedAtoms).toBe(250n);
    expect((await qg.inspectMemberAllocation(ORG_A, memberId))?.reservedAtoms).toBe(250n);

    await qg.releaseHold(ORG_A, "req-fb");
    expect((await qg.inspectOrgState(ORG_A))?.reservedAtoms).toBe(0n);
    expect((await qg.inspectKeySpend(keyId, "LIFETIME"))?.reservedAtoms).toBe(0n);
    expect((await qg.inspectMemberAllocation(ORG_A, memberId))?.reservedAtoms).toBe(0n);
  });
});
