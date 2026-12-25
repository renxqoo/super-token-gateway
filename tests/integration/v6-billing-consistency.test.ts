import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  QuotaUnavailableError,
  activateOrResetSubscription,
  adminAdjustWallet,
  admitWithHydration,
  auditBillingConservation,
  cancelOrExpireSubscription,
  computeSpendWindowKey,
  createRedisQuotaGuard,
  createSettlementBatcher,
  creditTopup,
  expireDueGrants,
  grantCredit,
  hydrateOrgBalance,
  reconcileQuotaCache,
  refundUsageCharge,
  settleChargeBatch,
  type QuotaGuard,
  type ReserveRequest,
  type SettlementItem,
} from "@gateway/billing";
import { fastUuidV7, prepareUsageChargesMonth } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { PaymentError, initiateOrderRefund } from "@gateway/payments";
import type { SQL } from "bun";
import {
  addUtcMonths,
  findFreePort,
  seedBillingOrg,
  seedBillingPlan,
  startIsolatedPgRedis,
  waitFor,
} from "./v6-test-infra.ts";

let infra: Awaited<ReturnType<typeof startIsolatedPgRedis>> | null = null;
let db!: SQL;
let redis!: QuotaGuard;
let modelId = "";
let currentUtcMonth = "";
let orgSeq = 0;

const mkCharge = (
  orgId: string,
  keyId: string,
  cost: bigint,
  extra?: Partial<SettlementItem>,
): SettlementItem => ({
  requestId: fastUuidV7(),
  organizationId: orgId,
  apiKeyId: keyId,
  modelId,
  operation: "chat.completions",
  status: "SETTLED",
  customerCurrency: "USD",
  customerCostAtoms: cost,
  ...extra,
});
const topup = (
  orgId: string,
  cashAtoms: bigint,
  idem: string,
  bonusAtoms?: bigint,
  bonusExpiresAt?: string,
) =>
  creditTopup(db, redis, {
    organizationId: orgId,
    cashAtoms,
    bonusAtoms,
    bonusExpiresAt,
    idempotencyKey: idem,
  });
const admit = (
  orgId: string,
  keyId: string,
  maxEstAtoms: bigint,
  extra?: Partial<ReserveRequest>,
) =>
  admitWithHydration(db, redis, {
    organizationId: orgId,
    requestId: fastUuidV7(),
    apiKeyId: keyId,
    maxEstAtoms,
    ...extra,
  });

async function assertConserved() {
  const report = await auditBillingConservation(db, redis);
  expect(report.violations).toEqual([]);
  expect(report.ok).toBe(true);
}

const createOrgFixture = (
  currency: SettlementCurrency,
  opts?: { spendLimitAtoms?: bigint; spendLimitWindow?: "DAILY" | "MONTHLY" | "LIFETIME" },
) => seedBillingOrg(db, ++orgSeq, currency, opts);
const createPlanFixture = (currency: SettlementCurrency, allowanceAtoms: bigint) =>
  seedBillingPlan(db, currency, allowanceAtoms);

beforeAll(async () => {
  infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-billing-",
    pgUser: "v6_billing_pg",
    dbName: "stg_v6_billing_consistency",
  });
  db = infra.db;
  const [mRow] = await db<
    { month: string }[]
  >`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM') AS month`;
  currentUtcMonth = mRow!.month;
  modelId = fastUuidV7();
  await db`INSERT INTO public.models (id, public_id, display_name, provider_family) VALUES (${modelId}::uuid, 'gpt-test', 'GPT Test', 'openai')`;

  redis = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: "stg_t1",
    defaultGwId: "gw-test",
  });
  await waitFor(async () => ((await redis.ping()) ? true : null), 3_000);
});

afterAll(async () => {
  if (redis) await redis.close().catch(() => undefined);
  if (infra) await infra.stop();
});

describe("v6 billing consistency (PG 17 + Redis)", () => {
  test("Redis fail-closed rejects reserve with QuotaUnavailableError (503) when unreachable", async () => {
    const deadQg = createRedisQuotaGuard(`redis://127.0.0.1:${await findFreePort()}`, {
      connectionTimeoutMs: 300,
    });
    expect(await deadQg.ping()).toBe(false);
    await expect(
      deadQg.reserve({ organizationId: fastUuidV7(), requestId: fastUuidV7(), maxEstAtoms: 100n }),
    ).rejects.toThrow(QuotaUnavailableError);
    await deadQg.close();
  });

  test("B1: full wallet lifecycle, 3-tier deduction priority, refunds, expiries, resets, and I1-I6 conservation", async () => {
    const { orgId, keyId } = await createOrgFixture("USD");
    const planId = await createPlanFixture("USD", 500n);
    const now = Date.now();
    const soonIso = new Date(now + 60_000).toISOString();
    const laterIso = new Date(now + 3_600_000).toISOString();
    const pastIso = new Date(now - 60_000).toISOString();
    const periodStart = new Date(now - 1_000).toISOString();
    const periodEnd = new Date(now + 86_400_000).toISOString();

    const top1 = await topup(orgId, 1_000n, `b1-top-${orgId}`, 300n, laterIso);
    const topDup = await topup(orgId, 1_000n, `b1-top-${orgId}`, 300n, laterIso);
    expect([top1.applied, topDup.applied, topDup.transactionId]).toEqual([
      true,
      false,
      top1.transactionId,
    ]);

    const gSoon = await grantCredit(db, redis, {
      organizationId: orgId,
      source: "SIGNUP_BONUS",
      amountAtoms: 200n,
      expiresAt: soonIso,
      idempotencyKey: `b1-gsoon-${orgId}`,
    });
    await grantCredit(db, redis, {
      organizationId: orgId,
      source: "ADMIN_GRANT",
      amountAtoms: 150n,
      expiresAt: pastIso,
      idempotencyKey: `b1-gexp-${orgId}`,
    });
    const sub = await activateOrResetSubscription(db, redis, {
      organizationId: orgId,
      planId,
      allowanceAtoms: 500n,
      periodStart,
      periodEnd,
      nextAllowanceResetAt: periodEnd,
      idempotencyKey: `b1-sub-${orgId}`,
    });
    expect(sub.applied).toBe(true);

    const batcher = createSettlementBatcher(db, redis, { lowLoadFlushMs: 1 });
    const [req1, req2] = [fastUuidV7(), fastUuidV7()];
    expect((await admit(orgId, keyId, 650n, { requestId: req1 })).status).toBe("OK");
    const r1 = await batcher.submit(
      mkCharge(orgId, keyId, 650n, { requestId: req1, inputTokens: 100n, outputTokens: 50n }),
    );
    expect([r1.status, r1.subDeductedAtoms, r1.grantDeductedAtoms, r1.cashDeductedAtoms]).toEqual([
      "COMMITTED",
      500n,
      150n,
      0n,
    ]);

    expect((await admit(orgId, keyId, 600n, { requestId: req2 })).status).toBe("OK");
    const r2 = await batcher.submit(mkCharge(orgId, keyId, 600n, { requestId: req2 }));
    await batcher.drain();
    expect([r2.status, r2.subDeductedAtoms, r2.grantDeductedAtoms, r2.cashDeductedAtoms]).toEqual([
      "COMMITTED",
      0n,
      350n,
      250n,
    ]);

    const [soonRow] = await db<
      { remaining_atoms: string }[]
    >`SELECT remaining_atoms::text FROM public.wallet_grants WHERE id = ${gSoon.grantId!}::uuid`;
    expect(BigInt(soonRow!.remaining_atoms)).toBe(0n);

    const ref1 = await refundUsageCharge(db, redis, {
      chargeId: r2.chargeId!,
      amountAtoms: 200n,
      reason: "partial cash",
      idempotencyKey: `b1-ref1-${orgId}`,
    });
    const ref2 = await refundUsageCharge(db, redis, {
      chargeId: r2.chargeId!,
      amountAtoms: 150n,
      reason: "cash+grant",
      idempotencyKey: `b1-ref2-${orgId}`,
    });
    const refDup = await refundUsageCharge(db, redis, {
      chargeId: r2.chargeId!,
      amountAtoms: 150n,
      reason: "dup",
      idempotencyKey: `b1-ref2-${orgId}`,
    });
    expect([ref1.applied, ref1.cashRefundAtoms, ref1.grantRefundAtoms]).toEqual([true, 200n, 0n]);
    expect([
      ref2.cashRefundAtoms,
      ref2.grantRefundAtoms,
      Boolean(ref2.refundGrantId),
      refDup.applied,
    ]).toEqual([50n, 100n, true, false]);

    const [rollupRef] = await db<
      { refunded_atoms: string }[]
    >`SELECT refunded_atoms::text FROM public.usage_daily_rollups WHERE organization_id = ${orgId}::uuid`;
    expect(BigInt(rollupRef!.refunded_atoms)).toBe(350n);

    const expRes = await expireDueGrants(db, redis);
    expect([expRes.expiredGrantCount, expRes.expiredAtomsTotal]).toEqual([1, 150n]);

    const subReset = await activateOrResetSubscription(db, redis, {
      organizationId: orgId,
      planId,
      allowanceAtoms: 400n,
      periodStart,
      periodEnd,
      nextAllowanceResetAt: periodEnd,
      idempotencyKey: `b1-sub-reset-${orgId}`,
      mode: "RESET",
    });
    const subCancel = await cancelOrExpireSubscription(db, redis, {
      organizationId: orgId,
      subscriptionId: sub.subscriptionId,
      status: "CANCELLED",
      idempotencyKey: `b1-sub-cancel-${orgId}`,
    });
    const adj = await adminAdjustWallet(db, redis, {
      organizationId: orgId,
      cashDeltaAtoms: 250n,
      reason: "goodwill",
      idempotencyKey: `b1-adj-${orgId}`,
    });
    expect([
      subReset.applied,
      subReset.subscriptionId,
      subCancel.applied,
      subCancel.expiredAtoms,
      adj.applied,
      Boolean(adj.auditLogId),
    ]).toEqual([true, sub.subscriptionId, true, 400n, true, true]);
    await assertConserved();
  });

  test("B2: $0.01 USD and 10 POINTS under 100 concurrent high-estimate & exact requests -> 0 overspend", async () => {
    const batcher = createSettlementBatcher(db, redis, { lowLoadFlushMs: 1 });
    for (const currency of ["USD", "POINTS"] as const) {
      const { orgId, keyId } = await createOrgFixture(currency);
      await topup(orgId, 10_000_000n, `b2-top-${currency}-${orgId}`);

      const high = await Promise.all(
        Array.from({ length: 100 }, () => admit(orgId, keyId, 15_000_000n)),
      );
      expect(high.every((r) => r.status === "REJECT" && r.reason === "INSUFFICIENT_BALANCE")).toBe(
        true,
      );

      const exact = await Promise.all(
        Array.from({ length: 100 }, async () => {
          const reqId = fastUuidV7();
          const adm = await admit(orgId, keyId, 2_000_000n, { requestId: reqId });
          if (adm.status !== "OK") return null;
          return batcher.submit(
            mkCharge(orgId, keyId, 2_000_000n, { requestId: reqId, customerCurrency: currency }),
          );
        }),
      );
      await batcher.drain();
      expect(exact.filter((x) => x !== null).length).toBe(5);
      const snap = await hydrateOrgBalance(db, orgId);
      expect([snap.cashAtoms, snap.frozenDebt]).toEqual([0n, false]);
    }
    await assertConserved();
  });

  test("B3: $1.00 USD and 1,000 POINTS DAILY spend-limited keys under 200 concurrent requests + cross-midnight windowKey binding", async () => {
    const batcher = createSettlementBatcher(db, redis, { lowLoadFlushMs: 1 });
    const [limit, est, actual] = [1_000_000_000n, 25_000_000n, 20_000_000n];

    for (const currency of ["USD", "POINTS"] as const) {
      const { orgId, keyId } = await createOrgFixture(currency, {
        spendLimitAtoms: limit,
        spendLimitWindow: "DAILY",
      });
      await topup(orgId, 100_000_000_000n, `b3-top-${currency}-${orgId}`);

      const results = await Promise.all(
        Array.from({ length: 200 }, async () => {
          const reqId = fastUuidV7();
          const adm = await admit(orgId, keyId, est, {
            requestId: reqId,
            spendLimitAtoms: limit,
            spendLimitWindow: "DAILY",
          });
          if (adm.status !== "OK") return 0n;
          const res = await batcher.submit(
            mkCharge(orgId, keyId, actual, {
              requestId: reqId,
              spendWindowKey: adm.lease.spendWindowKey,
              customerCurrency: currency,
            }),
          );
          expect(res.status).toBe("COMMITTED");
          return actual;
        }),
      );
      await batcher.drain();
      const totalSettled = results.reduce((a, b) => a + b, 0n);
      expect(totalSettled).toBeGreaterThan(0n);
      expect(totalSettled).toBeLessThanOrEqual(limit);

      const wk = computeSpendWindowKey("DAILY", Date.now());
      const [pgB] = await db<
        { spent_atoms: string; spend_version: string }[]
      >`SELECT spent_atoms::text, spend_version::text FROM public.api_key_spend_buckets WHERE api_key_id = ${keyId}::uuid AND window_key = ${wk}`;
      const rB = await redis.inspectKeySpend(keyId, wk);
      expect([
        BigInt(pgB!.spent_atoms),
        rB?.spentAtoms,
        rB?.spendVersion,
        rB?.reservedAtoms,
      ]).toEqual([totalSettled, totalSettled, BigInt(pgB!.spend_version), 0n]);
    }

    const { orgId: midOrg, keyId: midKey } = await createOrgFixture("USD", {
      spendLimitAtoms: limit,
      spendLimitWindow: "DAILY",
    });
    await topup(midOrg, 5_000_000_000n, `b3-mid-top-${midOrg}`);
    const boundDay = computeSpendWindowKey("DAILY", Date.now() - 86_400_000);
    const midReq = fastUuidV7();
    const midAdm = await admit(midOrg, midKey, 100_000_000n, {
      requestId: midReq,
      spendLimitAtoms: limit,
      spendLimitWindow: "DAILY",
      windowKey: boundDay,
    });
    expect(midAdm.status === "OK" && midAdm.lease.spendWindowKey).toBe(boundDay);
    const midSettle = await batcher.submit(
      mkCharge(midOrg, midKey, 80_000_000n, {
        requestId: midReq,
        spendWindowKey: midAdm.status === "OK" ? midAdm.lease.spendWindowKey : null,
      }),
    );
    await batcher.drain();
    expect(midSettle.status).toBe("COMMITTED");
    const rBound = await redis.inspectKeySpend(midKey, boundDay);
    expect([rBound?.spentAtoms, rBound?.reservedAtoms]).toEqual([80_000_000n, 0n]);
    await assertConserved();
  });

  test("B4: single org 100 concurrent settlements interleaved with 20 mutations -> 0 deadlocks & 0 Redis-PG drift", async () => {
    const { orgId, keyId } = await createOrgFixture("USD");
    await topup(orgId, 50_000_000_000n, `b4-seed-${orgId}`);
    const pastIso = new Date(Date.now() - 5_000).toISOString();
    for (let i = 0; i < 4; i++) {
      await grantCredit(db, redis, {
        organizationId: orgId,
        source: "ADMIN_GRANT",
        amountAtoms: 500_000n,
        expiresAt: pastIso,
        idempotencyKey: `b4-exp-${i}-${orgId}`,
      });
    }
    const seedBatch = await settleChargeBatch(
      db,
      Array.from({ length: 4 }, () => mkCharge(orgId, keyId, 1_000_000n)),
    );
    await redis.syncBalance(seedBatch.orgSnapshots.get(orgId)!);

    const batcher = createSettlementBatcher(db, redis, { lanes: 4, lowLoadFlushMs: 1 });
    const settleTasks = Array.from({ length: 100 }, async () => {
      const reqId = fastUuidV7();
      expect((await admit(orgId, keyId, 2_000_000n, { requestId: reqId })).status).toBe("OK");
      expect(
        (await batcher.submit(mkCharge(orgId, keyId, 1_500_000n, { requestId: reqId }))).status,
      ).toBe("COMMITTED");
    });
    const mutTasks = [
      ...Array.from({ length: 8 }, (_, i) => topup(orgId, 10_000_000n, `b4-top-${i}-${orgId}`)),
      ...seedBatch.items.map((x, i) =>
        refundUsageCharge(db, redis, {
          chargeId: x.chargeId!,
          amountAtoms: 500_000n,
          reason: `b4-ref-${i}`,
          idempotencyKey: `b4-ref-${i}-${orgId}`,
        }),
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        adminAdjustWallet(db, redis, {
          organizationId: orgId,
          cashDeltaAtoms: 250_000n,
          reason: `b4-adj-${i}`,
          idempotencyKey: `b4-adj-${i}-${orgId}`,
        }),
      ),
      ...Array.from({ length: 4 }, () => expireDueGrants(db, redis)),
    ];
    await Promise.all([...settleTasks, ...mutTasks]);
    await batcher.drain();

    const [pgSnap, rState] = await Promise.all([
      hydrateOrgBalance(db, orgId),
      redis.inspectOrgState(orgId),
    ]);
    expect([rState?.balanceVersion, rState?.availAtoms, rState?.reservedAtoms]).toEqual([
      pgSnap.balanceVersion,
      pgSnap.exactAvailAtoms,
      0n,
    ]);
    await assertConserved();
  });

  test("C3: STALE_EXPIRY rehydrates cleanly on hydrated_as_of_ms with unchanged balance_version (zero livelock)", async () => {
    const { orgId, keyId } = await createOrgFixture("USD");
    await grantCredit(db, redis, {
      organizationId: orgId,
      source: "SIGNUP_BONUS",
      amountAtoms: 500_000_000n,
      expiresAt: new Date(Date.now() + 350).toISOString(),
      idempotencyKey: `c3-grant-${orgId}`,
    });
    const before = await redis.inspectOrgState(orgId);
    expect(before?.availAtoms).toBe(500_000_000n);
    expect(before?.nextExpiryMs).toBeGreaterThan(0);

    await Bun.sleep(450);
    const rejected = await admit(orgId, keyId, 100_000_000n);
    expect(rejected.status === "REJECT" && rejected.reason).toBe("INSUFFICIENT_BALANCE");

    const after = await redis.inspectOrgState(orgId);
    expect([after?.availAtoms, after?.nextExpiryMs, after?.balanceVersion]).toEqual([
      0n,
      0,
      before!.balanceVersion,
    ]);
    expect(after!.hydratedAsOfMs).toBeGreaterThan(before!.hydratedAsOfMs);

    await expireDueGrants(db, redis);
    await assertConserved();
  });

  test("C5: poison-row and cross-month duplicate isolation commits healthy siblings & stays 100% idempotent", async () => {
    const { orgId, keyId } = await createOrgFixture("USD");
    await topup(orgId, 10_000_000n, `c5-top-${orgId}`);
    const prevMonth = addUtcMonths(currentUtcMonth, -1);
    await prepareUsageChargesMonth(db, prevMonth);

    const crossReqId = fastUuidV7();
    expect(
      (
        await settleChargeBatch(db, [
          mkCharge(orgId, keyId, 1_000_000n, {
            requestId: crossReqId,
            createdAt: `${prevMonth}-15T12:00:00.000Z`,
          }),
        ])
      ).items[0]!.status,
    ).toBe("COMMITTED");

    const healthyReqs = [fastUuidV7(), fastUuidV7(), fastUuidV7()];
    const mixed = await settleChargeBatch(db, [
      mkCharge(orgId, keyId, 100_000n, { requestId: healthyReqs[0]! }),
      mkCharge(orgId, keyId, 1_000_000n, { requestId: crossReqId }),
      mkCharge(orgId, keyId, 200_000n, { requestId: healthyReqs[1]! }),
      mkCharge(orgId, keyId, 500_000n, { createdAt: "2020-01-15T00:00:00.000Z" }),
      mkCharge(orgId, keyId, 500_000n, { customerCurrency: "POINTS" }),
      mkCharge(orgId, keyId, 300_000n, { requestId: healthyReqs[2]! }),
    ]);
    expect(mixed.items.map((x) => x.status)).toEqual([
      "COMMITTED",
      "ALREADY_SETTLED",
      "COMMITTED",
      "ERROR",
      "ERROR",
      "COMMITTED",
    ]);

    const replay = await settleChargeBatch(
      db,
      healthyReqs.map((requestId) => mkCharge(orgId, keyId, 100_000n, { requestId })),
    );
    expect(replay.items.map((x) => x.status)).toEqual([
      "ALREADY_SETTLED",
      "ALREADY_SETTLED",
      "ALREADY_SETTLED",
    ]);

    await redis.syncBalance(await hydrateOrgBalance(db, orgId));
    expect((await hydrateOrgBalance(db, orgId)).cashAtoms).toBe(8_400_000n);
    await assertConserved();
  });

  test("C1: dead-gateway sweep cleans SIGKILL orphan and expired holds idempotently without underflow", async () => {
    const { orgId, keyId } = await createOrgFixture("USD");
    await topup(orgId, 5_000_000n, `c1-top-${orgId}`);
    await redis.heartbeat("gw-alive-1", 15);

    const [aliveReq, deadReq, expReq] = [fastUuidV7(), fastUuidV7(), fastUuidV7()];
    for (const [requestId, gwId, maxEstAtoms, ttlMs] of [
      [aliveReq, "gw-alive-1", 500_000n, 30_000],
      [deadReq, "gw-sigkill", 900_000n, 30_000],
      [expReq, "gw-alive-1", 700_000n, 100],
    ] as const) {
      expect(
        (
          await redis.reserve({
            organizationId: orgId,
            requestId,
            apiKeyId: keyId,
            gwId,
            maxEstAtoms,
            ttlMs,
          })
        ).status,
      ).toBe("OK");
    }

    await Bun.sleep(150);
    expect((await redis.sweepOrphanHolds()).holdsSwept).toBe(1);
    const spared = await redis.inspectOrgState(orgId);
    expect([spared?.reservedAtoms, spared?.holdsCount, spared?.inflight]).toEqual([
      1_400_000n,
      2,
      2,
    ]);

    expect((await redis.sweepOrphanHolds({ deadGraceMs: 100 })).holdsSwept).toBe(1);
    const mid = await redis.inspectOrgState(orgId);
    expect([mid?.reservedAtoms, mid?.holdsCount, mid?.inflight]).toEqual([500_000n, 1, 1]);

    expect(await redis.releaseHold(orgId, deadReq)).toBe(false);
    expect(
      (
        await redis.syncSettle({
          organizationId: orgId,
          requestId: deadReq,
          orgBalance: await hydrateOrgBalance(db, orgId),
        })
      ).released,
    ).toBe(false);

    expect(await redis.releaseHold(orgId, aliveReq)).toBe(true);
    const end = await redis.inspectOrgState(orgId);
    expect([end?.reservedAtoms, end?.holdsCount, end?.inflight]).toEqual([0n, 0, 0]);
    await assertConserved();
  });

  test("voluntary refund & involuntary chargeback cross-org clawback with ASC lock order (0 deadlocks)", async () => {
    const { orgId: orgA, keyId: keyA } = await createOrgFixture("USD");
    const { orgId: orgB, keyId: keyB } = await createOrgFixture("USD");

    async function seedOrder(
      referee: string,
      referrer: string,
      extId: string,
      cash: bigint,
      bonus: bigint,
      reward: bigint,
    ) {
      const orderId = fastUuidV7();
      await db`INSERT INTO public.payment_orders (id, organization_id, kind, provider, external_id, status, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, paid_at) VALUES (${orderId}::uuid, ${referee}::uuid, 'TOPUP', 'stripe', ${extId}, 'PAID', 'USD', 1000, 'USD', ${cash.toString()}::bigint, ${bonus.toString()}::bigint, now())`;
      await creditTopup(db, redis, {
        organizationId: referee,
        cashAtoms: cash,
        bonusAtoms: bonus,
        idempotencyKey: `ord-top-${orderId}`,
        referenceType: "payment_order",
        referenceId: orderId,
      });
      const rGrant = await grantCredit(db, redis, {
        organizationId: referrer,
        source: "REFERRAL_REWARD",
        amountAtoms: reward,
        idempotencyKey: `ord-ref-${orderId}`,
        referenceType: "payment_order",
        referenceId: orderId,
      });
      await db`INSERT INTO public.referral_rewards (referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms, wallet_grant_id) VALUES (${referrer}::uuid, ${referee}::uuid, 'FIRST_TOPUP', ${orderId}, 'USD', ${reward.toString()}::bigint, ${rGrant.grantId!}::uuid)`;
      return orderId;
    }

    const order1 = await seedOrder(orgB, orgA, `pi-1-${orgB}`, 1_000n, 200n, 100n);
    const spend = await settleChargeBatch(db, [mkCharge(orgB, keyB, 800n)]);
    await redis.syncBalance(spend.orgSnapshots.get(orgB)!);

    await expect(
      initiateOrderRefund(db, redis, {
        paymentOrderId: order1,
        provider: "stripe",
        externalRefundId: `re-hi-${order1}`,
        kind: "REFUND",
        fiatCents: 1000,
        reason: "exceeds cash balance",
      }),
    ).rejects.toThrow(PaymentError);

    const partialReq = {
      paymentOrderId: order1,
      provider: "stripe" as const,
      externalRefundId: `re-half-${order1}`,
      kind: "REFUND" as const,
      fiatCents: 400,
      reason: "partial refund",
    };
    const [partial, partialDup] = [
      await initiateOrderRefund(db, redis, partialReq),
      await initiateOrderRefund(db, redis, partialReq),
    ];
    expect([
      partial.applied,
      partial.orderStatus,
      partial.bonusClawbackAtoms,
      partial.referralClawbackAtoms,
      partialDup.applied,
    ]).toEqual([true, "PARTIALLY_REFUNDED", 0n, 40n, false]);

    const [order2, order3] = [
      await seedOrder(orgA, orgB, `pi-2-${orgA}`, 500n, 100n, 50n),
      await seedOrder(orgB, orgA, `pi-3-${orgB}`, 500n, 100n, 50n),
    ];
    const drainA = await settleChargeBatch(db, [mkCharge(orgA, keyA, 550n)]);
    await redis.syncBalance(drainA.orgSnapshots.get(orgA)!);

    const [cbA, refB] = await Promise.all([
      initiateOrderRefund(db, redis, {
        paymentOrderId: order2,
        provider: "stripe",
        externalRefundId: `cb-a-${order2}`,
        kind: "CHARGEBACK",
        fiatCents: 1000,
        reason: "chargeback dispute",
      }),
      initiateOrderRefund(db, redis, {
        paymentOrderId: order3,
        provider: "stripe",
        externalRefundId: `ref-b-${order3}`,
        kind: "REFUND",
        fiatCents: 500,
        reason: "concurrent partial refund",
      }),
    ]);
    expect([
      cbA.orderStatus,
      cbA.referralClawbackAtoms,
      refB.orderStatus,
      refB.bonusClawbackAtoms,
    ]).toEqual(["CHARGEBACK", 50n, "PARTIALLY_REFUNDED", 50n]);

    const frozenRej = await redis.reserve({
      organizationId: orgA,
      requestId: fastUuidV7(),
      apiKeyId: keyA,
      maxEstAtoms: 1n,
    });
    expect(frozenRej.status === "REJECT" && frozenRej.reason).toBe("FROZEN_DEBT");

    await reconcileQuotaCache(db, redis);
    await assertConserved();
  });

  test("C4 & H8 & M2: guarded reset never resurrects cancelled/upgraded sub, cross-org idempotency/refund returns 409, reconcile filters old buckets", async () => {
    const [{ orgId: org1, keyId: key1 }, { orgId: org2 }] = await Promise.all([
      createOrgFixture("USD"),
      createOrgFixture("USD"),
    ]);
    const [planA, planB] = await Promise.all([
      createPlanFixture("USD", 500n),
      createPlanFixture("USD", 2_000n),
    ]);
    const now = Date.now();
    const [pStart, pEnd, dueAt, nextAt] = [-3_600_000, 86_400_000, -1_000, 43_200_000].map((d) =>
      new Date(now + d).toISOString(),
    );
    const subAct = (
      orgId: string,
      planId: string,
      allowanceAtoms: bigint,
      nextAllowanceResetAt: string,
      idempotencyKey: string,
      extra?: Partial<Parameters<typeof activateOrResetSubscription>[2]>,
    ) =>
      activateOrResetSubscription(db, redis, {
        organizationId: orgId,
        planId,
        allowanceAtoms,
        periodStart: pStart!,
        periodEnd: pEnd!,
        nextAllowanceResetAt,
        idempotencyKey,
        ...extra,
      });

    const sub1 = await subAct(org1, planA, 500n, dueAt!, `c4-act1-${org1}`);
    await cancelOrExpireSubscription(db, redis, {
      organizationId: org1,
      subscriptionId: sub1.subscriptionId,
      status: "CANCELLED",
      idempotencyKey: `c4-cancel1-${org1}`,
    });
    const staleC = await subAct(org1, planA, 500n, nextAt!, `c4-stale-c-${org1}`, {
      mode: "RESET",
      expectedSubscriptionId: sub1.subscriptionId,
      expectedResetAt: dueAt!,
    });
    expect(staleC.applied).toBe(false);
    expect(
      await db`SELECT id FROM public.subscriptions WHERE organization_id = ${org1}::uuid AND status = 'ACTIVE'`,
    ).toHaveLength(0);

    const subOrig = await subAct(org2, planA, 500n, dueAt!, `c4-orig-${org2}`);
    const subUp = await subAct(org2, planB, 2_000n, nextAt!, `c4-up-${org2}`, { mode: "ACTIVATE" });
    const staleU = await subAct(org2, planA, 500n, nextAt!, `c4-stale-u-${org2}`, {
      mode: "RESET",
      expectedSubscriptionId: subOrig.subscriptionId,
      expectedResetAt: dueAt!,
    });
    expect(staleU.applied).toBe(false);
    const [cur2] = await db<
      { id: string; plan_id: string; remaining_atoms: string }[]
    >`SELECT id, plan_id, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${org2}::uuid AND status = 'ACTIVE'`;
    expect([cur2!.id, cur2!.plan_id, cur2!.remaining_atoms]).toEqual([
      subUp.subscriptionId,
      planB,
      "2000",
    ]);

    const sharedKey = `h8-shared-${org1}`;
    await topup(org1, 1_000n, sharedKey);
    await expect(topup(org2, 1_000n, sharedKey)).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_CONFLICT",
      httpStatus: 409,
    });

    const [ord1, ord2, ord3] = [fastUuidV7(), fastUuidV7(), fastUuidV7()];
    await db`INSERT INTO public.payment_orders (id, organization_id, kind, provider, external_id, status, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, paid_at) VALUES (${ord1}::uuid, ${org1}::uuid, 'TOPUP', 'stripe', ${`ext-${ord1}`}, 'PAID', 'USD', 500, 'USD', 500, 0, now()), (${ord2}::uuid, ${org1}::uuid, 'TOPUP', 'alipay', ${`ext-${ord2}`}, 'PAID', 'USD', 500, 'USD', 500, 0, now()), (${ord3}::uuid, ${org1}::uuid, 'TOPUP', 'stripe', ${`ext-${ord3}`}, 'PAID', 'USD', 500, 'USD', 500, 0, now())`;
    const refCall = (paymentOrderId: string, externalRefundId: string) =>
      initiateOrderRefund(db, redis, {
        paymentOrderId,
        provider: "stripe",
        externalRefundId,
        kind: "REFUND",
        fiatCents: 100,
        reason: "conflict check",
      });
    await expect(refCall(ord2, `re-prov-${ord2}`)).rejects.toMatchObject({
      code: "PROVIDER_MISMATCH",
      statusCode: 409,
    });
    await refCall(ord1, `re-cross-${ord1}`);
    await expect(refCall(ord3, `re-cross-${ord1}`)).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_CONFLICT",
      statusCode: 409,
    });

    await db`INSERT INTO public.api_key_spend_buckets (api_key_id, window_key, currency, spent_atoms, spend_version) VALUES (${key1}::uuid, '2020-01-01', 'USD', 999, 1)`;
    await reconcileQuotaCache(db, redis);
    expect(await redis.inspectKeySpend(key1, "2020-01-01")).toBeNull();
    await assertConserved();
  });
});
