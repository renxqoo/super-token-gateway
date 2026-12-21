import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  fastUuid,
  getApiKeySpend,
  resetApiKeySpend,
  type AcquireHoldInput,
  type CommitTerminalInput,
  type LedgerOptions,
  type SpendLimitWindow,
} from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const CONSERVATION_CLEAN = {
  ok: true,
  unbalanced_journals: 0,
  broken_lots: 0,
  wallet_mismatches: 0,
  reservation_mismatches: 0,
  customer_ledger_mismatches: 0,
  supplier_ledger_mismatches: 0,
  open_holds: 0,
  unknown_holds: 0,
};

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type Ledger = ReturnType<typeof createLedgerEngine>;

async function withKeyLeaseTest(
  options: LedgerOptions,
  run: (ctx: { db: SQL; f: Fixture; ledger: Ledger; expiresAt: string }) => Promise<void>,
) {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, {
      batchWindowMs: 2,
      maxBatchSize: 64,
      leaseIdleReleaseMs: 30_000,
      walletLeaseIdleReleaseMs: 30_000,
      ...options,
    });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    try {
      await run({ db, f, ledger, expiresAt });
    } finally {
      await ledger.drain();
    }
  });
}

async function setupFundedKey(
  f: Fixture,
  tag: string,
  spendLimitAtoms: string,
  spendLimitWindow: SpendLimitWindow = "DAILY",
) {
  const acctId = f.billingAccount.id;
  await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "PTS",
    external_ref: `${tag}-cash`,
    amount_atoms: "10000000",
    kind: "CASH",
  });
  for (const [label, accountId] of [
    ["a", f.accountA.id],
    ["b", f.accountB.id],
  ] as const) {
    await f.ledger.rechargeSupplier({
      account_id: accountId,
      currency: "USD",
      external_ref: `${tag}-sup-${label}`,
      amount_atoms: "10000000",
    });
  }
  const keyFields = {
    billing_account_id: acctId,
    name: `k-${tag}`,
    verifier: `v-${tag}`,
    prefix: `stg_${tag.slice(0, 6)}`,
  };
  const key = await f.catalog.upsertApiKey({
    ...keyFields,
    spend_limit_atoms: spendLimitAtoms,
    spend_limit_window: spendLimitWindow,
  });
  return { acctId, key, keyFields };
}

async function acquireReq(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  apiKeyId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const requestId = overrides.request_id ?? fastUuid();
  const attemptId = overrides.attempt_id ?? crypto.randomUUID();
  const res = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: acctId,
    api_key_id: apiKeyId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "fp-key-lease",
    customer_atoms: "200",
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: "100",
    expires_at: expiresAt,
    ...overrides,
  });
  return { requestId, attemptId, res };
}

function settleReq(
  ledger: Ledger,
  f: Fixture,
  req: { requestId: string; attemptId: string },
  acctId: string,
  inputTokens: string,
  outputTokens = "0",
  overrides: Partial<CommitTerminalInput> = {},
) {
  return ledger.commitTerminal({
    request_id: req.requestId,
    billing_account_id: acctId,
    selected_attempt_id: req.attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
    ...overrides,
  });
}

async function acquireAndSettle(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  apiKeyId: string,
  expiresAt: string,
  settleInput: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const req = await acquireReq(ledger, f, acctId, apiKeyId, expiresAt, overrides);
  expect(req.res.ok).toBe(true);
  const settled = await settleReq(ledger, f, req, acctId, settleInput);
  if (!settled.ok) throw new Error(`Expected settlement success, got ${settled.code}`);
  return { req, settled };
}

async function warmKeyLeases(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  apiKeyId: string,
  expiresAt: string,
  customerAtoms = "200",
  supplierAtoms = "100",
) {
  const warm = await Promise.all(
    Array.from({ length: 4 }, () =>
      acquireReq(ledger, f, acctId, apiKeyId, expiresAt, {
        customer_atoms: customerAtoms,
        supplier_atoms: supplierAtoms,
      }),
    ),
  );
  expect(warm.every((w) => w.res.ok)).toBe(true);
  const settled = await Promise.all(
    warm.map((w) => settleReq(ledger, f, w, acctId, customerAtoms)),
  );
  expect(settled.every((s) => s.ok && !s.replayed)).toBe(true);
}

async function holdCount(db: SQL, ids: string[]) {
  const [row] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ANY(${ids}::uuid[])
  `;
  return row!.n;
}

async function activeKeyLeaseSummary(db: SQL, apiKeyId: string) {
  const [row] = await db<
    {
      active_count: number;
      total_count: number;
      remaining_atoms: string;
      spent_atoms: string;
      window_expires_at: string | null;
    }[]
  >`
    SELECT
      count(*) FILTER (WHERE state = 'ACTIVE')::int AS active_count,
      count(*)::int AS total_count,
      coalesce(sum(remaining_atoms) FILTER (WHERE state = 'ACTIVE'), 0)::text AS remaining_atoms,
      coalesce(sum(spent_atoms) FILTER (WHERE state = 'ACTIVE'), 0)::text AS spent_atoms,
      max(window_expires_at::text) FILTER (WHERE state = 'ACTIVE') AS window_expires_at
    FROM public.api_key_leases WHERE api_key_id = ${apiKeyId}::uuid
  `;
  return row!;
}

async function assertRiskAuditMatches(db: SQL) {
  const diffs = await db`
    (SELECT * FROM public.inference_risk_audit EXCEPT ALL SELECT * FROM public.inference_risk_totals)
    UNION ALL
    (SELECT * FROM public.inference_risk_totals EXCEPT ALL SELECT * FROM public.inference_risk_audit)
  `;
  expect(diffs).toEqual([]);
}

async function readHoldState(db: SQL, requestId: string) {
  const [row] = await db<
    { api_key_lease_id: string | null; key_reserved_atoms: string; state: string }[]
  >`
    SELECT api_key_lease_id::text, key_reserved_atoms::text, state
    FROM public.billing_holds WHERE request_id = ${requestId}::uuid
  `;
  return row!;
}

async function expectSpend(
  db: SQL,
  keyId: string,
  spent: string,
  reserved = "0",
  extra: Record<string, string | null> = {},
) {
  expect(await getApiKeySpend(db, keyId)).toMatchObject({
    spent_atoms: spent,
    reserved_atoms: reserved,
    ...extra,
  });
}

async function releaseAndAudit(ledger: Ledger) {
  await ledger.releaseIdleLeases();
  expect(await ledger.auditConservation()).toMatchObject(CONSERVATION_CLEAN);
}

test.each<SpendLimitWindow>(["DAILY", "MONTHLY", "LIFETIME"])(
  "spend-limited %s key gets api_key_lease, hits leased_fast with key_spend_counted=true, exact getApiKeySpend, and clean conservation",
  (window) =>
    withKeyLeaseTest({ reservationMode: "leased_fast" }, async ({ db, f, ledger, expiresAt }) => {
      const { acctId, key } = await setupFundedKey(f, `t1-${window}`, "500000", window);
      await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
      const afterWarm = await activeKeyLeaseSummary(db, key.id);
      expect(afterWarm.active_count).toBe(1);
      expect(BigInt(afterWarm.remaining_atoms) > 0n).toBe(true);
      expect(afterWarm.window_expires_at).not.toBeNull();

      const fastReqs = await Promise.all(
        Array.from({ length: 6 }, () => acquireReq(ledger, f, acctId, key.id, expiresAt)),
      );
      expect(fastReqs.every((r) => r.res.ok)).toBe(true);
      const fastIds = fastReqs.map((r) => r.requestId);
      expect(await holdCount(db, fastIds)).toBe(0);

      const fastSettled = await Promise.all(
        fastReqs.map((r) => settleReq(ledger, f, r, acctId, "120", "80")),
      );
      expect(fastSettled.every((r) => r.ok && !r.replayed && r.customer_atoms === "200")).toBe(
        true,
      );
      expect(await holdCount(db, fastIds)).toBe(0);

      const chargeRows = await db<{ request_id: string; key_spend_counted: boolean }[]>`
        SELECT request_id::text AS request_id, key_spend_counted
        FROM public.billing_charges WHERE request_id = ANY(${fastIds}::uuid[])
      `;
      expect(chargeRows).toHaveLength(6);
      expect(chargeRows.every((c) => c.key_spend_counted)).toBe(true);

      const activeLease = await activeKeyLeaseSummary(db, key.id);
      expect(activeLease).toMatchObject({ active_count: 1, spent_atoms: "1200" });
      expect(BigInt(activeLease.remaining_atoms) > 0n).toBe(true);
      await expectSpend(db, key.id, "2000", "0", {
        spend_limit_atoms: "500000",
        spend_limit_window: window,
        remaining_atoms: "498000",
      });
      expect(await ledger.auditConservation()).toMatchObject(CONSERVATION_CLEAN);

      await releaseAndAudit(ledger);
      expect(await activeKeyLeaseSummary(db, key.id)).toMatchObject({
        active_count: 0,
        remaining_atoms: "0",
        spent_atoms: "0",
      });
      await expectSpend(db, key.id, "2000", "0", { remaining_atoms: "498000" });
      const [rawKey] = await db<{ spent_atoms: string; reserved_atoms: string }[]>`
        SELECT spent_atoms::text, reserved_atoms::text FROM public.api_keys WHERE id = ${key.id}::uuid
      `;
      expect(rawKey).toEqual({ spent_atoms: "2000", reserved_atoms: "0" });
    }),
);

test("hot spend-limited key refills adaptively, reclaims idle key lease near cap, and enforces exact limit with zero overdraft under concurrency", () =>
  withKeyLeaseTest(
    { reservationMode: "leased_fast", leasedFastMinHeadroomMultiplier: 4 },
    async ({ db, f, ledger, expiresAt }) => {
      const limit = 25_000n;
      const { acctId, key } = await setupFundedKey(f, "t2-enforce", limit.toString(), "DAILY");
      await warmKeyLeases(ledger, f, acctId, key.id, expiresAt, "50", "25");
      let totalSettled = 200n;

      for (let round = 0; round < 14; round++) {
        const batch = await Promise.all(
          Array.from({ length: 15 }, () =>
            acquireReq(ledger, f, acctId, key.id, expiresAt, {
              customer_atoms: "50",
              supplier_atoms: "25",
            }),
          ),
        );
        expect(batch.every((r) => r.res.ok)).toBe(true);
        const settled = await Promise.all(batch.map((r) => settleReq(ledger, f, r, acctId, "50")));
        expect(settled.every((s) => s.ok && !s.replayed)).toBe(true);
        totalSettled += 750n;
        await Bun.sleep(15);
      }

      expect((await activeKeyLeaseSummary(db, key.id)).total_count).toBeGreaterThanOrEqual(2);

      const burst = await Promise.all(
        Array.from({ length: 40 }, () =>
          acquireReq(ledger, f, acctId, key.id, expiresAt, {
            customer_atoms: "500",
            supplier_atoms: "250",
          }),
        ),
      );
      const admitted = burst.filter((b) => b.res.ok);
      const rejected = burst.filter((b) => !b.res.ok);
      expect(admitted.length).toBeGreaterThan(0);
      expect(rejected.length).toBeGreaterThan(0);
      expect(rejected.every((r) => !r.res.ok && r.res.code === "key_spend_limit_exceeded")).toBe(
        true,
      );

      const settledBurst = await Promise.all(
        admitted.map((r) => settleReq(ledger, f, r, acctId, "500")),
      );
      expect(settledBurst.every((s) => s.ok && !s.replayed)).toBe(true);
      totalSettled += BigInt(admitted.length) * 500n;
      expect(totalSettled <= limit).toBe(true);

      const leftover = limit - totalSettled;
      if (leftover > 0n) {
        const over = await acquireReq(ledger, f, acctId, key.id, expiresAt, {
          customer_atoms: (leftover + 1n).toString(),
          supplier_atoms: "1",
        });
        expect(over.res).toMatchObject({ ok: false, code: "key_spend_limit_exceeded" });
        await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, leftover.toString(), {
          customer_atoms: leftover.toString(),
          supplier_atoms: "1",
        });
        totalSettled += leftover;
      }

      expect(totalSettled).toBe(limit);
      const denied = await acquireReq(ledger, f, acctId, key.id, expiresAt, {
        customer_atoms: "1",
        supplier_atoms: "1",
      });
      expect(denied.res).toMatchObject({ ok: false, code: "key_spend_limit_exceeded" });
      await expectSpend(db, key.id, limit.toString(), "0", { remaining_atoms: "0" });
      await releaseAndAudit(ledger);
    },
  ));

test("refund and positive adjustment on holdless api_key_lease charges stay exact while active, after close, and when spend limit is removed", () =>
  withKeyLeaseTest({ reservationMode: "leased_fast" }, async ({ db, f, ledger, expiresAt }) => {
    const { acctId, key, keyFields } = await setupFundedKey(f, "t3-refund", "500000", "DAILY");
    await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);

    const [r1, r2] = await Promise.all([
      acquireReq(ledger, f, acctId, key.id, expiresAt),
      acquireReq(ledger, f, acctId, key.id, expiresAt),
    ]);
    expect(r1!.res.ok && r2!.res.ok).toBe(true);
    expect(await holdCount(db, [r1!.requestId, r2!.requestId])).toBe(0);
    const [s1, s2] = await Promise.all([
      settleReq(ledger, f, r1!, acctId, "200"),
      settleReq(ledger, f, r2!, acctId, "200"),
    ]);
    if (!s1?.ok || !s2?.ok) throw new Error("Expected holdless leased charges to settle");
    expect(await holdCount(db, [r1!.requestId, r2!.requestId])).toBe(0);
    expect(await activeKeyLeaseSummary(db, key.id)).toMatchObject({
      active_count: 1,
      spent_atoms: "400",
    });

    await ledger.refundCharge({
      charge_id: s1.charge_id,
      external_ref: "t3-ref-1",
      amount_atoms: "40",
      reason: "active",
    });
    expect(await activeKeyLeaseSummary(db, key.id)).toMatchObject({
      active_count: 1,
      spent_atoms: "0",
    });
    await expectSpend(db, key.id, "1160");

    const { req: r3 } = await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "200");
    expect(await holdCount(db, [r3.requestId])).toBe(0);
    expect((await activeKeyLeaseSummary(db, key.id)).spent_atoms).toBe("200");

    await ledger.adjustCharge({
      charge_id: s2.charge_id,
      external_ref: "t3-adj-1",
      delta_atoms: "25",
      reason: "active",
    });
    expect((await activeKeyLeaseSummary(db, key.id)).spent_atoms).toBe("0");
    await expectSpend(db, key.id, "1385");

    await ledger.releaseIdleLeases();
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(0);
    await ledger.refundCharge({
      charge_id: s2.charge_id,
      external_ref: "t3-ref-2",
      amount_atoms: "30",
      reason: "closed",
    });
    await expectSpend(db, key.id, "1355");

    await f.catalog.upsertApiKey({ ...keyFields, id: key.id, spend_limit_atoms: null });
    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "100");
    await expectSpend(db, key.id, "1455", "0", { spend_limit_atoms: null });

    await f.catalog.upsertApiKey({
      ...keyFields,
      id: key.id,
      spend_limit_atoms: "500000",
      spend_limit_window: "DAILY",
    });
    await expectSpend(db, key.id, "1355", "0", {
      spend_limit_atoms: "500000",
      remaining_atoms: "498645",
    });
    await releaseAndAudit(ledger);
  }));

test("mid-flight upsertApiKey mutations and resetApiKeySpend flush or close active api_key_leases without deadlock", () =>
  withKeyLeaseTest({ reservationMode: "leased_fast" }, async ({ db, f, ledger, expiresAt }) => {
    const { acctId, key, keyFields } = await setupFundedKey(f, "t4-mut", "500000", "DAILY");
    const updateKey = (
      patch: Partial<{
        spend_limit_atoms: string | null;
        spend_limit_window: SpendLimitWindow;
        enabled: boolean;
      }>,
    ) => f.catalog.upsertApiKey({ ...keyFields, id: key.id, ...patch });

    await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "200");
    expect((await activeKeyLeaseSummary(db, key.id)).spent_atoms).toBe("200");

    const inFlight = await acquireReq(ledger, f, acctId, key.id, expiresAt);
    expect(inFlight.res.ok).toBe(true);
    const [mutated, settledInFlight] = await Promise.all([
      updateKey({ spend_limit_atoms: "200000", spend_limit_window: "DAILY" }),
      settleReq(ledger, f, inFlight, acctId, "180"),
    ]);
    expect(mutated.spend_limit_atoms).toBe("200000");
    expect(settledInFlight.ok).toBe(true);
    await expectSpend(db, key.id, "1180", "0", { spend_limit_atoms: "200000" });

    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "120");
    await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(1);
    await updateKey({ spend_limit_atoms: "200000", spend_limit_window: "MONTHLY" });
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(0);
    await expectSpend(db, key.id, "2100", "0", { spend_limit_window: "MONTHLY" });

    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "100");
    await expectSpend(db, key.id, "2200", "0", { spend_limit_window: "MONTHLY" });

    await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(1);
    await updateKey({ spend_limit_atoms: null, spend_limit_window: "MONTHLY" });
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(0);
    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "150");

    await updateKey({ spend_limit_atoms: "500000", spend_limit_window: "DAILY", enabled: true });
    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "50");
    await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(1);
    await updateKey({ spend_limit_atoms: "500000", spend_limit_window: "DAILY", enabled: false });
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(0);

    await updateKey({ spend_limit_atoms: "500000", spend_limit_window: "DAILY", enabled: true });
    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "50");
    await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "200");
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(1);

    expect(await resetApiKeySpend(db, key.id)).toMatchObject({
      spent_atoms: "0",
      reserved_atoms: "0",
      remaining_atoms: "500000",
    });
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(0);

    await acquireAndSettle(ledger, f, acctId, key.id, expiresAt, "175");
    await expectSpend(db, key.id, "175", "0", { remaining_atoms: "499825" });
    await releaseAndAudit(ledger);
  }));

test("expired yesterday DAILY api_key_lease crash recovery detaches open hold and credits monthly/lifetime without corrupting today's daily spend", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "t5-roll", "500000", "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const crashedNode = createLedgerEngine(db, {
      reservationMode: "strict",
      batchWindowMs: 2,
      maxBatchSize: 64,
      leaseIdleReleaseMs: 60_000,
      walletLeaseIdleReleaseMs: 60_000,
    });
    const workerNode = createLedgerEngine(db, {
      enableLeases: false,
      batchWindowMs: 2,
      maxBatchSize: 64,
    });
    try {
      await warmKeyLeases(crashedNode, f, acctId, key.id, expiresAt);
      const [h1, h2] = await Promise.all([
        acquireReq(crashedNode, f, acctId, key.id, expiresAt),
        acquireReq(crashedNode, f, acctId, key.id, expiresAt),
      ]);
      expect(h1!.res.ok && h2!.res.ok).toBe(true);
      expect((await settleReq(crashedNode, f, h1!, acctId, "150")).ok).toBe(true);

      const [lease] = await db<{ id: string; spent_atoms: string }[]>`
        SELECT id::text AS id, spent_atoms::text AS spent_atoms
        FROM public.api_key_leases WHERE api_key_id = ${key.id}::uuid AND state = 'ACTIVE'
      `;
      expect(lease).toMatchObject({ spent_atoms: "150" });
      expect(await readHoldState(db, h2!.requestId)).toMatchObject({
        api_key_lease_id: lease!.id,
        key_reserved_atoms: "0",
      });

      const [monthCheck] = await db<{ same_month: boolean }[]>`
        SELECT date_trunc('month', now() AT TIME ZONE 'UTC') =
          date_trunc('month', (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '12 hours')) AS same_month
      `;
      await db`
        UPDATE public.api_keys
        SET spend_window_start = (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day') AT TIME ZONE 'UTC',
            spend_window_changed_at = (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day') AT TIME ZONE 'UTC',
            monthly_window_start = date_trunc('month', date_trunc('day', now() AT TIME ZONE 'UTC') - interval '12 hours') AT TIME ZONE 'UTC',
            lifetime_window_start = (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 day') AT TIME ZONE 'UTC',
            spent_atoms = 800
        WHERE id = ${key.id}::uuid
      `;
      await db`
        UPDATE public.api_key_leases
        SET window_start = (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '12 hours') AT TIME ZONE 'UTC',
            window_expires_at = (date_trunc('day', now() AT TIME ZONE 'UTC')) AT TIME ZONE 'UTC',
            expires_at = clock_timestamp() - interval '5 seconds'
        WHERE id = ${lease!.id}::uuid
      `;

      expect(await workerNode.sweepExpiredLeases()).toBeGreaterThanOrEqual(1);
      const [closedRow] = await db<
        { state: string; remaining_atoms: string; spent_atoms: string }[]
      >`
        SELECT state, remaining_atoms::text, spent_atoms::text FROM public.api_key_leases WHERE id = ${lease!.id}::uuid
      `;
      expect(closedRow).toEqual({ state: "CLOSED", remaining_atoms: "0", spent_atoms: "0" });
      expect(await readHoldState(db, h2!.requestId)).toMatchObject({
        api_key_lease_id: null,
        key_reserved_atoms: "200",
      });

      const [keyAfter] = await db<
        {
          spent_atoms: string;
          monthly_spent_atoms: string;
          lifetime_spent_atoms: string;
          reserved_atoms: string;
        }[]
      >`
        SELECT spent_atoms::text, monthly_spent_atoms::text, lifetime_spent_atoms::text, reserved_atoms::text
        FROM public.api_keys WHERE id = ${key.id}::uuid
      `;
      expect(keyAfter!.spent_atoms).toBe("0");
      expect(keyAfter!.reserved_atoms).toBe("200");
      expect(keyAfter!.lifetime_spent_atoms).toBe("950");
      if (monthCheck!.same_month) expect(keyAfter!.monthly_spent_atoms).toBe("950");

      expect(await workerNode.auditConservation()).toMatchObject({
        ok: true,
        reservation_mismatches: 0,
        open_holds: 1,
      });
      expect(await workerNode.releaseHold(h2!.requestId)).toBe(true);
      await crashedNode.drain();
      expect(await workerNode.auditConservation()).toMatchObject(CONSERVATION_CLEAN);
      await expectSpend(db, key.id, "0", "0", { remaining_atoms: "500000" });
    } finally {
      await crashedNode.drain();
      await workerNode.drain();
    }
  }));

test("SHADOW-only inference_risk_limits allows leased_fast with exact risk rollups; upgrading to ENFORCE blocks leased_fast and enforces budget", () =>
  withKeyLeaseTest(
    { reservationMode: "leased_fast", riskLimitsCacheMs: 50 },
    async ({ db, f, ledger, expiresAt }) => {
      const { acctId, key } = await setupFundedKey(f, "t6-risk", "500000", "DAILY");
      await db`
        INSERT INTO public.inference_risk_limits (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms)
        VALUES
          ('PLATFORM', '*', 'USD', 'SHADOW', 300, 80),
          ('BILLING_ACCOUNT', ${acctId}, 'USD', 'SHADOW', 300, 80),
          ('SUPPLIER', ${f.accountA.id}, 'USD', 'SHADOW', 300, 80)
      `;
      await ledger.refreshRiskLimits();
      await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);

      const fastReqs = await Promise.all(
        Array.from({ length: 5 }, () => acquireReq(ledger, f, acctId, key.id, expiresAt)),
      );
      expect(fastReqs.every((r) => r.res.ok)).toBe(true);
      const fastIds = fastReqs.map((r) => r.requestId);
      expect(await holdCount(db, fastIds)).toBe(0);

      const settled = await Promise.all(
        fastReqs.map((r) => settleReq(ledger, f, r, acctId, "120", "80")),
      );
      expect(settled.every((s) => s.ok && !s.replayed && s.supplier_cost_atoms === "100")).toBe(
        true,
      );
      expect(await holdCount(db, fastIds)).toBe(0);

      const totalsAfterShadow = await db<
        { scope: string; pending_atoms: string; booked_atoms: string; invalid_claims: number }[]
      >`
        SELECT scope, pending_atoms::text, booked_atoms::text, invalid_claims::int
        FROM public.inference_risk_totals ORDER BY scope
      `;
      expect([...totalsAfterShadow]).toEqual(
        ["BILLING_ACCOUNT", "PLATFORM", "SUPPLIER"].map((scope) => ({
          scope,
          pending_atoms: "0",
          booked_atoms: "900",
          invalid_claims: 0,
        })),
      );
      await assertRiskAuditMatches(db);

      await db`
        UPDATE public.inference_risk_limits
        SET mode = 'ENFORCE', max_exposure_atoms = 1050, max_request_atoms = 120
        WHERE scope = 'PLATFORM'
      `;
      await ledger.refreshRiskLimits();

      const enforcedOk = await acquireReq(ledger, f, acctId, key.id, expiresAt);
      expect(enforcedOk.res.ok).toBe(true);
      expect(await holdCount(db, [enforcedOk.requestId])).toBe(1);
      expect((await settleReq(ledger, f, enforcedOk, acctId, "120", "80")).ok).toBe(true);
      expect((await acquireReq(ledger, f, acctId, key.id, expiresAt)).res).toMatchObject({
        ok: false,
        code: "risk_budget_exhausted",
      });

      await assertRiskAuditMatches(db);
      await releaseAndAudit(ledger);
    },
  ));

test("strict-mode leased holds with api_key_leases support commit_leased_batch, releaseHold, markUnknown, and switchSupplierAttempt detachment", () =>
  withKeyLeaseTest({ reservationMode: "strict" }, async ({ db, f, ledger, expiresAt }) => {
    const { acctId, key } = await setupFundedKey(f, "t7-strict", "500000", "DAILY");
    await warmKeyLeases(ledger, f, acctId, key.id, expiresAt);
    expect((await activeKeyLeaseSummary(db, key.id)).active_count).toBe(1);

    const [h1, h2, h3, h4] = await Promise.all(
      Array.from({ length: 4 }, () => acquireReq(ledger, f, acctId, key.id, expiresAt)),
    );
    const all = [h1!, h2!, h3!, h4!];
    expect(all.every((h) => h.res.ok)).toBe(true);

    const holdRows = await db<
      {
        wallet_lease_id: string | null;
        supplier_lease_id: string | null;
        api_key_lease_id: string | null;
        key_reserved_atoms: string;
      }[]
    >`
      SELECT wallet_lease_id::text, supplier_lease_id::text, api_key_lease_id::text, key_reserved_atoms::text
      FROM public.billing_holds WHERE request_id = ANY(${all.map((h) => h.requestId)}::uuid[])
    `;
    expect(holdRows).toHaveLength(4);
    expect(
      holdRows.every(
        (h) =>
          h.wallet_lease_id !== null &&
          h.supplier_lease_id !== null &&
          h.api_key_lease_id !== null &&
          h.key_reserved_atoms === "0",
      ),
    ).toBe(true);

    expect((await settleReq(ledger, f, h1!, acctId, "160")).ok).toBe(true);
    expect((await activeKeyLeaseSummary(db, key.id)).spent_atoms).toBe("160");

    expect(await ledger.releaseHold(h2!.requestId)).toBe(true);
    expect(await readHoldState(db, h2!.requestId)).toMatchObject({
      api_key_lease_id: null,
      state: "RELEASED",
    });
    await expectSpend(db, key.id, "960", "400");

    expect(await ledger.markUnknown(h3!.requestId)).toBe(true);
    expect(await readHoldState(db, h3!.requestId)).toEqual({
      api_key_lease_id: null,
      key_reserved_atoms: "200",
      state: "UNKNOWN",
    });
    expect((await settleReq(ledger, f, h3!, acctId, "150")).ok).toBe(true);

    const nextAttemptId = crypto.randomUUID();
    expect(
      await ledger.switchSupplierAttempt({
        request_id: h4!.requestId,
        failed_attempt_id: h4!.attemptId,
        failed_outcome: "FAILED",
        next_attempt_id: nextAttemptId,
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "150",
        required_customer_atoms: "300",
      }),
    ).toMatchObject({ ok: true, held_atoms: "300" });
    expect(await readHoldState(db, h4!.requestId)).toMatchObject({
      api_key_lease_id: null,
      key_reserved_atoms: "300",
    });
    const s4 = await settleReq(
      ledger,
      f,
      { requestId: h4!.requestId, attemptId: nextAttemptId },
      acctId,
      "280",
      "0",
      { channel_id: f.channelB.id },
    );
    expect(s4.ok).toBe(true);

    const charges = await db<{ key_spend_counted: boolean }[]>`
      SELECT key_spend_counted FROM public.billing_charges
      WHERE request_id = ANY(${[h1!.requestId, h3!.requestId, h4!.requestId]}::uuid[])
    `;
    expect(charges).toHaveLength(3);
    expect(charges.every((c) => c.key_spend_counted)).toBe(true);

    await expectSpend(db, key.id, "1390", "0", { remaining_atoms: "498610" });
    await releaseAndAudit(ledger);
    await expectSpend(db, key.id, "1390", "0", { remaining_atoms: "498610" });
  }));
