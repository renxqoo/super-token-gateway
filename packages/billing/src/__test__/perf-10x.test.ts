import { describe, expect, test } from "bun:test";
import { MAX_LUA_SAFE_ATOMS } from "@gateway/kernel";
import type { RedisClient, SQL } from "bun";
import {
  BILLING_LUA_SCRIPTS,
  BillingError,
  type HydratedOrgBalance,
  admitWithHydration,
  createMemoryQuotaGuard,
  createRedisQuotaGuard,
  createSettlementBatcher,
  refreshUsageDailyRollups,
  runUsageMonitorEvaluation,
  settleChargeBatch,
} from "../index.ts";
import { pruneBoundedMap } from "../escrow-lease-ops.ts";

const ORG_A = "00000000-0000-7000-8000-000000000101";
const ORG_B = "00000000-0000-7000-8000-000000000102";
const KEY_1 = "00000000-0000-7000-8000-000000000201";
const USER_1 = "00000000-0000-7000-8000-000000000301";
const MODEL_1 = "00000000-0000-7000-8000-000000000401";

function makeSnap(overrides: Partial<HydratedOrgBalance> = {}): HydratedOrgBalance {
  return {
    organizationId: ORG_A,
    currency: "USD",
    cashAtoms: 1_000_000n,
    grantAtoms: 0n,
    subscriptionAtoms: 0n,
    exactAvailAtoms: 1_000_000n,
    balanceVersion: 1n,
    hydratedAsOfMs: 1_700_000_000_000,
    frozenDebt: false,
    nextExpiryMs: 0,
    ...overrides,
  };
}

describe("Stage 1B perf-10x billing optimizations", () => {
  test("admitWithHydration singleflight deduplicates 100 concurrent cold misses into 1 PG hydration per entity", async () => {
    const now = 1_700_000_000_000;
    const qg = createMemoryQuotaGuard({ now: () => now, defaultGwId: "gw-sf" });
    let orgReads = 0;
    let keyReads = 0;
    let memberReads = 0;

    const queryFn = async (strings: TemplateStringsArray) => {
      const q = strings.join("?");
      await Bun.sleep(5);
      if (q.includes("FROM public.wallets w CROSS JOIN eff_ts")) {
        orgReads += 1;
        return [
          {
            organization_id: ORG_A,
            currency: "USD",
            cash_atoms: "1000000",
            balance_version: "1",
            frozen_debt: false,
            hydrated_as_of_ms: String(now),
            grant_atoms: "0",
            sub_atoms: "0",
            next_expiry_ms: "0",
          },
        ];
      }
      if (q.includes("FROM public.api_keys k")) {
        keyReads += 1;
        return [
          {
            api_key_id: KEY_1,
            currency: "USD",
            spent_atoms: "0",
            spend_version: "1",
          },
        ];
      }
      if (q.includes("FROM public.enterprise_member_allocations")) {
        memberReads += 1;
        return [
          {
            organization_id: ORG_A,
            user_id: USER_1,
            currency: "USD",
            allocated_atoms: "1000000",
            spent_atoms: "0",
            allocation_version: "1",
            expires_at_ms: "0",
          },
        ];
      }
      return [];
    };

    const fakeTx = Object.assign(queryFn, { array: (v: unknown) => v, json: (v: unknown) => v });
    const fakeDb = Object.assign(queryFn, {
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    }) as unknown as SQL;

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        admitWithHydration(fakeDb, qg, {
          organizationId: ORG_A,
          requestId: `sf-req-${i}`,
          apiKeyId: KEY_1,
          memberUserId: USER_1,
          maxEstAtoms: 1_000n,
          spendLimitAtoms: 500_000n,
          spendLimitWindow: "LIFETIME",
        }),
      ),
    );
    expect(results.every((r) => r.status === "OK")).toBe(true);
    expect(orgReads).toBe(1);
    expect(keyReads).toBe(1);
    expect(memberReads).toBe(1);
  });

  test("RedisQuotaGuard coalesces concurrent same-org reserve() calls into 1 RESERVE_BATCH EVALSHA while keeping single calls on RESERVE", async () => {
    const evalShas: string[] = [];
    const fakeClient = {
      connected: true,
      connect: async () => undefined,
      close: () => undefined,
      send: async (cmd: string, args: readonly (string | number)[]) => {
        if (cmd === "EVALSHA") {
          const sha = String(args[0]);
          evalShas.push(sha);
          if (sha === BILLING_LUA_SCRIPTS.RESERVE.sha1) {
            return ["OK", "", "1700000000000", "2", "5"];
          }
          if (sha === BILLING_LUA_SCRIPTS.RESERVE_BATCH.sha1) {
            const count = Number(args[9]);
            return Array.from({ length: count }, (_, idx) =>
              idx === 0
                ? ["OK", "", "1700000000000", "2", "5"]
                : ["REJECT", "INSUFFICIENT_BALANCE", "1700000000000", "2", "5"],
            );
          }
        }
        return null;
      },
    } as unknown as RedisClient;

    const qg = createRedisQuotaGuard(fakeClient, { keyPrefix: "stg_rb" });
    const single = await qg.reserve({
      organizationId: ORG_A,
      requestId: "r-single",
      maxEstAtoms: 10n,
    });
    expect(single.status).toBe("OK");
    expect(evalShas).toEqual([BILLING_LUA_SCRIPTS.RESERVE.sha1]);

    evalShas.length = 0;
    const burst = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        qg.reserve({
          organizationId: ORG_A,
          requestId: `r-burst-${i}`,
          maxEstAtoms: 100n,
        }),
      ),
    );
    expect(evalShas).toEqual([BILLING_LUA_SCRIPTS.RESERVE_BATCH.sha1]);
    expect(burst[0]?.status).toBe("OK");
    expect(
      burst.slice(1).every((r) => r.status === "REJECT" && r.reason === "INSUFFICIENT_BALANCE"),
    ).toBe(true);
    await qg.close();
  });

  test("RedisQuotaGuard syncSettleBatch groups by org into 1 SYNC_SETTLE_BATCH EVALSHA with exact monotonic flags and C2 isolation", async () => {
    const evalCalls: { sha: string; args: readonly (string | number)[] }[] = [];
    const fakeClient = {
      connected: true,
      connect: async () => undefined,
      close: () => undefined,
      send: async (cmd: string, args: readonly (string | number)[]) => {
        if (cmd === "EVALSHA") {
          const sha = String(args[0]);
          evalCalls.push({ sha, args });
          if (sha === BILLING_LUA_SCRIPTS.SYNC_SETTLE_BATCH.sha1) {
            const reqCount = Number(args[13]);
            return [
              "1",
              "1700000000000",
              Array.from({ length: reqCount }, () => 1),
              ["1"],
              ["1"],
              ["0"],
            ];
          }
        }
        return null;
      },
    } as unknown as RedisClient;

    const qg = createRedisQuotaGuard(fakeClient, { keyPrefix: "stg_sb" });
    const res = await qg.syncSettleBatch([
      {
        organizationId: ORG_A,
        requestId: "req-1",
        orgBalance: makeSnap({ balanceVersion: 2n, exactAvailAtoms: 900n }),
        keySpend: {
          apiKeyId: KEY_1,
          windowKey: "LIFETIME",
          currency: "USD",
          spentAtoms: 100n,
          spendVersion: 2n,
        },
        memberAllocation: {
          organizationId: ORG_A,
          userId: USER_1,
          currency: "USD",
          allocatedAtoms: 1_000n,
          spentAtoms: 100n,
          allocationVersion: 2n,
          expiresAtMs: 0,
          revoked: false,
        },
      },
      {
        organizationId: ORG_A,
        requestId: "req-2",
        orgBalance: makeSnap({ balanceVersion: 2n, exactAvailAtoms: 900n }),
        keySpend: {
          apiKeyId: KEY_1,
          windowKey: "LIFETIME",
          currency: "USD",
          spentAtoms: 100n,
          spendVersion: 2n,
        },
        memberAllocation: {
          organizationId: ORG_A,
          userId: USER_1,
          currency: "USD",
          allocatedAtoms: 1_000n,
          spentAtoms: 100n,
          allocationVersion: 2n,
          expiresAtMs: 0,
          revoked: false,
        },
      },
      {
        organizationId: ORG_A,
        requestId: "req-3",
        orgBalance: makeSnap({ balanceVersion: 3n, exactAvailAtoms: 800n }),
      },
    ]);

    expect(evalCalls).toHaveLength(1);
    expect(evalCalls[0]!.sha).toBe(BILLING_LUA_SCRIPTS.SYNC_SETTLE_BATCH.sha1);
    expect(res).toEqual([
      { released: true, orgUpdated: true, keyUpdated: true, memberUpdated: true },
      { released: true, orgUpdated: false, keyUpdated: false, memberUpdated: false },
      { released: true, orgUpdated: true, keyUpdated: false },
    ]);

    evalCalls.length = 0;
    await expect(
      qg.syncSettleBatch([
        {
          organizationId: ORG_A,
          requestId: "ok-a",
          orgBalance: makeSnap({ balanceVersion: 4n, exactAvailAtoms: 700n }),
        },
        {
          organizationId: ORG_A,
          requestId: "bad-overflow",
          orgBalance: makeSnap({ balanceVersion: 5n, exactAvailAtoms: MAX_LUA_SAFE_ATOMS + 1n }),
        },
        {
          organizationId: ORG_A,
          requestId: "ok-b",
          orgBalance: makeSnap({ balanceVersion: 6n, exactAvailAtoms: 600n }),
        },
      ]),
    ).rejects.toThrow(BillingError);
    expect(evalCalls).toHaveLength(1);
    expect(evalCalls[0]!.sha).toBe(BILLING_LUA_SCRIPTS.SYNC_SETTLE_BATCH.sha1);
    await qg.close();
  });

  test("renewHoldBatch works in MemoryQuotaGuard and batches per org via RENEW_HOLD_BATCH in RedisQuotaGuard", async () => {
    let now = 1_700_000_000_000;
    const mem = createMemoryQuotaGuard({ now: () => now, defaultHoldTtlMs: 1_000 });
    await mem.hydrateOrg(makeSnap({ organizationId: ORG_A, exactAvailAtoms: 1_000n }));
    await mem.hydrateOrg(makeSnap({ organizationId: ORG_B, exactAvailAtoms: 1_000n }));
    await mem.reserve({ organizationId: ORG_A, requestId: "a1", maxEstAtoms: 100n, ttlMs: 1_000 });
    await mem.reserve({ organizationId: ORG_B, requestId: "b1", maxEstAtoms: 100n, ttlMs: 1_000 });
    now += 800;
    const memRenewed = await mem.renewHoldBatch([
      { orgId: ORG_A, requestId: "a1", ttlMs: 5_000 },
      { orgId: ORG_A, requestId: "missing", ttlMs: 5_000 },
      { orgId: ORG_B, requestId: "b1", ttlMs: 5_000 },
    ]);
    expect(memRenewed).toEqual([true, false, true]);
    now += 1_500;
    expect((await mem.sweepOrphanHolds()).holdsSwept).toBe(0);

    const shas: string[] = [];
    const fakeClient = {
      connected: true,
      connect: async () => undefined,
      close: () => undefined,
      send: async (cmd: string, args: readonly (string | number)[]) => {
        if (cmd === "EVALSHA") {
          const sha = String(args[0]);
          shas.push(sha);
          if (sha === BILLING_LUA_SCRIPTS.RENEW_HOLD_BATCH.sha1) {
            const key = String(args[2]);
            return key.includes(ORG_A) ? [1, 0] : [1];
          }
        }
        return null;
      },
    } as unknown as RedisClient;
    const rq = createRedisQuotaGuard(fakeClient, { keyPrefix: "stg_rn" });
    const redisRenewed = await rq.renewHoldBatch([
      { orgId: ORG_A, requestId: "a1", ttlMs: 5_000 },
      { orgId: ORG_B, requestId: "b1", ttlMs: 5_000 },
      { orgId: ORG_A, requestId: "a-missing", ttlMs: 5_000 },
    ]);
    expect(redisRenewed).toEqual([true, true, false]);
    expect(shas).toEqual([
      BILLING_LUA_SCRIPTS.RENEW_HOLD_BATCH.sha1,
      BILLING_LUA_SCRIPTS.RENEW_HOLD_BATCH.sha1,
    ]);
    await rq.close();
  });

  test("RedisQuotaGuard sweepOrphanHolds iterates non-blocking SWEEP_EXPIRED cursor slices until done", async () => {
    const cursors: string[] = [];
    let call = 0;
    const fakeClient = {
      connected: true,
      connect: async () => undefined,
      close: () => undefined,
      send: async (cmd: string, args: readonly (string | number)[]) => {
        if (cmd === "SMEMBERS") return [ORG_A];
        if (cmd === "EVALSHA" && String(args[0]) === BILLING_LUA_SCRIPTS.SWEEP_EXPIRED.sha1) {
          cursors.push(String(args[9]));
          call += 1;
          if (call === 1) return [256, "42", 1];
          return [14, "0", 0];
        }
        return null;
      },
    } as unknown as RedisClient;
    const rq = createRedisQuotaGuard(fakeClient, { keyPrefix: "stg_sw" });
    const res = await rq.sweepOrphanHolds({ deadGraceMs: 5_000 });
    expect(res).toEqual({ orgsScanned: 1, holdsSwept: 270 });
    expect(cursors).toEqual(["0", "42"]);
    await rq.close();
  });

  test("settleChargeBatch executes 5 RTTs on warm pricing_snapshots cache, computes nextExpiryMs in JS, and never caches rolled-back snapshot IDs", async () => {
    const queries: string[] = [];
    let failInsert = true;
    const fakeTx = Object.assign(
      (first: TemplateStringsArray | Record<string, unknown>[]) => {
        if (!("raw" in first)) return first;
        const q = first.join("?");
        queries.push(q);
        if (q.includes("FROM public.wallets")) {
          return Promise.resolve([
            {
              organization_id: ORG_A,
              currency: "USD",
              cash_atoms: "5000",
              balance_version: "10",
              frozen_debt: false,
              now_iso: "2026-12-23T00:05:00.000000Z",
              now_ms: "1797984300000",
              epoch_min: "29966405",
            },
          ]);
        }
        if (q.includes("FROM public.subscriptions")) {
          return Promise.resolve([
            {
              id: "00000000-0000-7000-8000-000000000501",
              organization_id: ORG_A,
              remaining_atoms: "100",
              period_end_ms: "1797990000000",
            },
          ]);
        }
        if (q.includes("FROM public.wallet_grants")) {
          return Promise.resolve([
            {
              id: "00000000-0000-7000-8000-000000000601",
              organization_id: ORG_A,
              remaining_atoms: "200",
              expires_at_ms: "1797986000000",
            },
            {
              id: "00000000-0000-7000-8000-000000000602",
              organization_id: ORG_A,
              remaining_atoms: "300",
              expires_at_ms: "1797995000000",
            },
          ]);
        }
        if (q.includes("INSERT INTO public.pricing_snapshots")) {
          const digest = new Bun.CryptoHasher("sha256")
            .update('{"rc":"card-1","sc":"sup-1"}')
            .digest("hex");
          return Promise.resolve([{ digest_hex: digest, id: 77 }]);
        }
        if (q.includes("INSERT INTO public.usage_charges")) {
          if (failInsert) return Promise.reject(new Error("transient_rollback"));
          return Promise.resolve([{ id: "chg-ok" }]);
        }
        return Promise.resolve([]);
      },
      { array: (v: unknown) => v, json: (v: unknown) => v },
    );
    const fakeDb = Object.assign(async () => [], {
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    }) as unknown as SQL;

    const failed = await settleChargeBatch(fakeDb, [
      {
        requestId: "00000000-0000-7000-8000-000000000901",
        organizationId: ORG_A,
        modelId: MODEL_1,
        operation: "chat",
        status: "SETTLED",
        customerCurrency: "USD",
        customerCostAtoms: 300n,
        pricingSnapshot: { sc: "sup-1", rc: "card-1" },
      },
    ]);
    expect(failed.items[0]?.status).toBe("ERROR");
    expect(queries.some((q) => q.includes("INSERT INTO public.pricing_snapshots"))).toBe(true);

    failInsert = false;
    queries.length = 0;
    const coldOk = await settleChargeBatch(fakeDb, [
      {
        requestId: "00000000-0000-7000-8000-000000000902",
        organizationId: ORG_A,
        modelId: MODEL_1,
        operation: "chat",
        status: "SETTLED",
        customerCurrency: "USD",
        customerCostAtoms: 300n,
        pricingSnapshot: { rc: "card-1", sc: "sup-1" },
      },
    ]);
    expect(coldOk.items[0]?.status).toBe("COMMITTED");
    expect(coldOk.items[0]?.subDeductedAtoms).toBe(100n);
    expect(coldOk.items[0]?.grantDeductedAtoms).toBe(200n);
    expect(coldOk.items[0]?.cashDeductedAtoms).toBe(0n);
    expect(queries.filter((q) => q.includes("INSERT INTO public.pricing_snapshots"))).toHaveLength(
      1,
    );
    const snap = coldOk.orgSnapshots.get(ORG_A)!;
    expect(snap.subscriptionAtoms).toBe(0n);
    expect(snap.grantAtoms).toBe(300n);
    expect(snap.cashAtoms).toBe(5_000n);
    expect(snap.exactAvailAtoms).toBe(5_300n);
    expect(snap.balanceVersion).toBe(11n);
    expect(snap.nextExpiryMs).toBe(1_797_995_000_000);

    queries.length = 0;
    const warmOk = await settleChargeBatch(fakeDb, [
      {
        requestId: "00000000-0000-7000-8000-000000000903",
        organizationId: ORG_A,
        modelId: MODEL_1,
        operation: "chat",
        status: "SETTLED",
        customerCurrency: "USD",
        customerCostAtoms: 50n,
        pricingSnapshot: { sc: "sup-1", rc: "card-1" },
      },
    ]);
    expect(warmOk.items[0]?.status).toBe("COMMITTED");
    expect(queries).toHaveLength(5);
    expect(queries.some((q) => q.includes("INSERT INTO public.pricing_snapshots"))).toBe(false);
    expect(queries.some((q) => q.includes("WITH eff AS"))).toBe(false);
    expect(queries.some((q) => q.includes("ON CONFLICT (organization_id, idempotency_key)"))).toBe(
      true,
    );
  });

  test("refreshUsageDailyRollups advances XID window watermark cleanly without shipping raw rows", async () => {
    const executed: string[] = [];
    const fakeTx = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?");
        executed.push(q);
        if (q.includes("usage_rollup_watermark") && q.includes("FOR UPDATE")) {
          return [
            { value: { last_commit_xid: "100", last_id: "00000000-0000-0000-0000-000000000000" } },
          ];
        }
        if (q.includes("sample_xid")) {
          return [{ safe_xmin: "500", sample_xid: "120" }];
        }
        if (q.includes("WITH batch AS")) {
          return [{ processed_rows: "4200", upserted_buckets: "12" }];
        }
        return [];
      },
      { array: (v: unknown) => v, json: (v: unknown) => v },
    );
    const fakeDb = {
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    } as unknown as SQL;

    const res = await refreshUsageDailyRollups(fakeDb, 100);
    expect(res.processedRows).toBe(4_200);
    expect(res.upsertedBuckets).toBe(12);
    expect(res.watermark).toEqual({
      last_commit_xid: "139",
      last_id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
    });
    expect(res.hasMore).toBe(true);
    expect(executed.some((q) => q.includes("GROUP BY day, organization_id"))).toBe(true);
    expect(executed.some((q) => q.includes("ORDER BY public.xid8_to_int8"))).toBe(false);
  });

  test("symptom: runUsageMonitorEvaluation uses single-pass hash aggregation with stale-stats guards instead of double-scanning usage_charges or unaggregated UNION ALL", async () => {
    const queries: string[] = [];
    const beginModes: string[] = [];
    const queryFn = async (strings: TemplateStringsArray) => {
      const q = strings.join("?");
      queries.push(q);
      if (q.includes("FROM public.platform_settings")) return [];
      if (q.includes("FROM public.usage_daily_rollups")) {
        return [
          {
            organization_id: ORG_A,
            api_key_id: KEY_1,
            total_count: "30",
            burst_error_count: "25",
            reject_error_count: "28",
            minute_spend_atoms: "10000000",
            baseline_24h_atoms: "144000000",
          },
        ];
      }
      if (q.includes("INSERT INTO public.usage_monitor_findings")) {
        return [{ id: "finding-1" }];
      }
      return [];
    };
    const fakeTx = Object.assign(queryFn, { json: (v: unknown) => v });
    const fakeDb = Object.assign(queryFn, {
      json: (v: unknown) => v,
      begin: async (iso: string, fn: (tx: unknown) => Promise<unknown>) => {
        beginModes.push(iso);
        return fn(fakeTx);
      },
    }) as unknown as SQL;

    const summary = await runUsageMonitorEvaluation(fakeDb, {
      nowMs: Date.UTC(2026, 11, 23, 12, 30, 0),
      errorBurstThreshold: 20,
      highRejectRateBps: 5_000,
      highRejectMinRequests: 20,
      spendSpikeMultiplier: 5,
      spendSpikeMinAtoms: 1_000_000n,
    });
    expect(summary.errorBurstFindings).toBe(1);
    expect(summary.highRejectRateFindings).toBe(1);
    expect(summary.spendSpikeFindings).toBe(1);
    expect(summary.findingsCreated).toBe(3);
    expect(beginModes).toEqual(["isolation level read committed read only"]);
    expect(queries.some((q) => q.includes("SET LOCAL enable_nestloop = off"))).toBe(true);
    expect(queries.some((q) => q.includes("SET LOCAL enable_sort = off"))).toBe(true);
    const evalQueries = queries.filter((q) => q.includes("FROM public.usage_charges"));
    expect(evalQueries).toHaveLength(1);
    const singlePass = evalQueries[0]!;
    expect(singlePass.split("FROM public.usage_charges").length - 1).toBe(1);
    expect(singlePass.split("FROM public.inference_request_logs").length - 1).toBe(1);
    expect(singlePass).toContain("WITH req_logs AS MATERIALIZED");
    expect(singlePass).toContain("log_agg AS");
    expect(singlePass).toContain("charge_agg AS");
    expect(singlePass).toContain("merged AS MATERIALIZED");
    expect(singlePass).toContain("FROM public.usage_daily_rollups");
    expect(singlePass).not.toContain("UNION ALL");
    expect(singlePass).not.toContain("NOT EXISTS");
  });

  test("symptom: pruneBoundedMap evicts expired entries first and enforces hard cap under burst", () => {
    const map = new Map<string, number>();
    for (let i = 0; i < 4; i++) map.set(`old-${i}`, i < 2 ? 10 : 100);
    pruneBoundedMap(map, 4, (v) => v <= 10);
    expect([...map.keys()]).toEqual(["old-2", "old-3"]);

    map.set("fresh-1", 100);
    map.set("fresh-2", 100);
    pruneBoundedMap(map, 4, () => false);
    expect(map.size).toBe(3);
    expect(map.has("old-2")).toBe(false);
    expect([...map.keys()]).toEqual(["old-3", "fresh-1", "fresh-2"]);
  });

  test("createSettlementBatcher extends lowMs timer to highMs when queue crosses highLoadThreshold", async () => {
    let batchCount = 0;
    let totalItems = 0;
    const fakeTx = Object.assign(
      (first: TemplateStringsArray | Record<string, unknown>[], ...values: unknown[]) => {
        if (!("raw" in first)) return first;
        const q = first.join("?");
        if (q.includes("FROM public.wallets")) {
          return Promise.resolve([
            {
              organization_id: ORG_A,
              currency: "USD",
              cash_atoms: "100000",
              balance_version: "1",
              frozen_debt: false,
              now_iso: "2026-12-23T00:05:00.000000Z",
              now_ms: "1797984300000",
              epoch_min: "29966405",
            },
          ]);
        }
        if (q.includes("INSERT INTO public.usage_charges")) {
          batchCount += 1;
          const rows = Array.isArray(values[0]) ? values[0] : [];
          totalItems += rows.length;
          return Promise.resolve(rows.map((_, i) => ({ id: `c-${i}` })));
        }
        return Promise.resolve([]);
      },
      { array: (v: unknown) => v, json: (v: unknown) => v },
    );
    const fakeDb = {
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    } as unknown as SQL;

    const batcher = createSettlementBatcher(fakeDb, null, {
      lanes: 1,
      lowLoadFlushMs: 2,
      highLoadFlushMs: 25,
      highLoadThreshold: 4,
      maxBatchSize: 64,
    });
    const ps = Array.from({ length: 6 }, (_, i) =>
      batcher.submit({
        requestId: `00000000-0000-7000-8000-0000000009${String(i).padStart(2, "0")}`,
        organizationId: ORG_A,
        modelId: MODEL_1,
        operation: "chat",
        status: "SETTLED",
        customerCurrency: "USD",
        customerCostAtoms: 10n,
      }),
    );
    await Bun.sleep(6);
    ps.push(
      batcher.submit({
        requestId: "00000000-0000-7000-8000-000000000999",
        organizationId: ORG_A,
        modelId: MODEL_1,
        operation: "chat",
        status: "SETTLED",
        customerCurrency: "USD",
        customerCostAtoms: 10n,
      }),
    );
    const results = await Promise.all(ps);
    await batcher.drain();
    expect(results.every((r) => r.status === "COMMITTED")).toBe(true);
    expect(batchCount).toBe(1);
    expect(totalItems).toBe(7);
  });
});
