import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import { createLedgerEngine, createLedgerQueries, type AcquireHoldInput } from "@gateway/ledger";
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

async function activeLeaseCounts(db: SQL): Promise<{ wallet: number; supplier: number }> {
  const [row] = await db<{ wallet: number; supplier: number }[]>`
    SELECT
      (SELECT count(*)::int FROM public.wallet_leases WHERE state = 'ACTIVE') AS wallet,
      (SELECT count(*)::int FROM public.supplier_leases WHERE state = 'ACTIVE') AS supplier
  `;
  return row!;
}

async function acquireHoldReq(
  ledger: Ledger,
  f: Fixture,
  billingAccountId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const requestId = overrides.request_id ?? crypto.randomUUID();
  const attemptId = overrides.attempt_id ?? crypto.randomUUID();
  const res = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: billingAccountId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "fp-default",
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

function settleFlat(
  ledger: Ledger,
  f: Fixture,
  requestId: string,
  attemptId: string,
  billingAccountId: string,
  inputTokens: string,
  outputTokens: string,
  currency = "PTS",
  billingPriceId = f.flatBillingPrice.id,
) {
  return ledger.commitTerminal({
    request_id: requestId,
    billing_account_id: billingAccountId,
    selected_attempt_id: attemptId,
    channel_id: f.channelA.id,
    billing_price_id: billingPriceId,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    billing_pricing: { currency, rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
  });
}

test("leased idempotency serves concurrent hot wallets, handles replays and conflicts without retiring healthy leases", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, {
      leaseIdleReleaseMs: 60_000,
      leaseTtlMs: 60_000,
      batchWindowMs: 2,
      maxBatchSize: 64,
    });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    try {
      const hotA = await f.catalog.upsertBillingAccount({
        name: "hot-idem-a",
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      const hotB = await f.catalog.upsertBillingAccount({
        name: "hot-idem-b",
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      await f.ledger.rechargeSupplier({
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: "hot-idem-sup",
        amount_atoms: "500000000",
      });
      const walletA = await f.ledger.creditWallet({
        billing_account_id: hotA.id,
        currency: "PTS",
        external_ref: "hot-idem-a-cash",
        amount_atoms: "100000000",
        kind: "CASH",
      });
      const walletB = await f.ledger.creditWallet({
        billing_account_id: hotB.id,
        currency: "PTS",
        external_ref: "hot-idem-b-cash",
        amount_atoms: "100000000",
        kind: "CASH",
      });

      const warmup = await Promise.all([
        ...Array.from({ length: 12 }, (_, i) =>
          acquireHoldReq(ledger, f, hotA.id, expiresAt, {
            idempotency_key: `warm-a-${i}`,
            fingerprint: `fp-warm-a-${i}`,
          }),
        ),
        ...Array.from({ length: 12 }, (_, i) =>
          acquireHoldReq(ledger, f, hotB.id, expiresAt, {
            idempotency_key: `warm-b-${i}`,
            fingerprint: `fp-warm-b-${i}`,
          }),
        ),
      ]);
      expect(warmup.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
      await Promise.all(
        warmup.map((w, idx) =>
          settleFlat(ledger, f, w.requestId, w.attemptId, idx < 12 ? hotA.id : hotB.id, "50", "50"),
        ),
      );

      const initialLeases = await db<{ id: string; wallet_id: string }[]>`
        SELECT id::text, wallet_id::text
        FROM public.wallet_leases
        WHERE wallet_id IN (${walletA.wallet_id}::uuid, ${walletB.wallet_id}::uuid)
          AND state = 'ACTIVE'
      `;
      const leaseA = initialLeases.find((l) => l.wallet_id === walletA.wallet_id)?.id;
      const leaseB = initialLeases.find((l) => l.wallet_id === walletB.wallet_id)?.id;
      expect(leaseA).toBeDefined();
      expect(leaseB).toBeDefined();

      const leasedWave = await Promise.all([
        ...Array.from({ length: 16 }, (_, i) =>
          acquireHoldReq(ledger, f, hotA.id, expiresAt, {
            idempotency_key: `leased-a-${i}`,
            fingerprint: `fp-a-${i}`,
          }).then((x) => ({ ...x, acct: hotA.id, key: `leased-a-${i}`, fp: `fp-a-${i}` })),
        ),
        ...Array.from({ length: 16 }, (_, i) =>
          acquireHoldReq(ledger, f, hotB.id, expiresAt, {
            idempotency_key: `leased-b-${i}`,
            fingerprint: `fp-b-${i}`,
          }).then((x) => ({ ...x, acct: hotB.id, key: `leased-b-${i}`, fp: `fp-b-${i}` })),
        ),
      ]);
      expect(leasedWave.every((w) => w.res.ok && !w.res.replayed)).toBe(true);

      const waveRows = await db<
        { request_id: string; wallet_lease_id: string | null; supplier_lease_id: string | null }[]
      >`
        SELECT request_id::text, wallet_lease_id::text, supplier_lease_id::text
        FROM public.billing_holds
        WHERE request_id = ANY(${leasedWave.map((w) => w.requestId)}::uuid[])
      `;
      expect(waveRows).toHaveLength(32);
      for (const item of leasedWave) {
        const row = waveRows.find((r) => r.request_id === item.requestId);
        expect(row?.wallet_lease_id).toBe(item.acct === hotA.id ? leaseA! : leaseB!);
        expect(row?.supplier_lease_id).not.toBeNull();
      }

      const firstA = leasedWave[0]!;
      const firstB = leasedWave[16]!;
      const mixed = await Promise.all([
        acquireHoldReq(ledger, f, hotA.id, expiresAt, {
          idempotency_key: firstA.key,
          fingerprint: firstA.fp,
        }),
        acquireHoldReq(ledger, f, hotA.id, expiresAt, {
          idempotency_key: firstA.key,
          fingerprint: "fp-conflict-a",
        }),
        acquireHoldReq(ledger, f, hotB.id, expiresAt, {
          idempotency_key: firstB.key,
          fingerprint: firstB.fp,
        }),
        acquireHoldReq(ledger, f, hotB.id, expiresAt, {
          idempotency_key: firstB.key,
          fingerprint: "fp-conflict-b",
        }),
        acquireHoldReq(ledger, f, hotA.id, expiresAt, {
          idempotency_key: "intra-same-a",
          fingerprint: "fp-intra-same",
        }),
        acquireHoldReq(ledger, f, hotA.id, expiresAt, {
          idempotency_key: "intra-same-a",
          fingerprint: "fp-intra-same",
        }),
        acquireHoldReq(ledger, f, hotB.id, expiresAt, {
          idempotency_key: "intra-diff-b",
          fingerprint: "fp-intra-1",
        }),
        acquireHoldReq(ledger, f, hotB.id, expiresAt, {
          idempotency_key: "intra-diff-b",
          fingerprint: "fp-intra-2",
        }),
      ]);

      expect(mixed[0]!.res).toMatchObject({
        ok: true,
        replayed: true,
        request_id: firstA.requestId,
      });
      expect(mixed[1]!.res).toMatchObject({ ok: false, code: "idempotency_conflict" });
      expect(mixed[2]!.res).toMatchObject({
        ok: true,
        replayed: true,
        request_id: firstB.requestId,
      });
      expect(mixed[3]!.res).toMatchObject({ ok: false, code: "idempotency_conflict" });

      const intraSame = [mixed[4]!, mixed[5]!];
      const intraSameNew = intraSame.filter((x) => x.res.ok && !x.res.replayed);
      const intraSameReplay = intraSame.filter((x) => x.res.ok && x.res.replayed);
      expect(intraSameNew).toHaveLength(1);
      expect(intraSameReplay).toHaveLength(1);
      expect(intraSameReplay[0]!.res).toMatchObject({
        ok: true,
        replayed: true,
        request_id: intraSameNew[0]!.requestId,
      });

      const intraDiff = [mixed[6]!, mixed[7]!];
      const intraDiffNew = intraDiff.filter((x) => x.res.ok && !x.res.replayed);
      const intraDiffConflict = intraDiff.filter(
        (x) => !x.res.ok && x.res.code === "idempotency_conflict",
      );
      expect(intraDiffNew).toHaveLength(1);
      expect(intraDiffConflict).toHaveLength(1);

      const soloReplay = await acquireHoldReq(ledger, f, hotA.id, expiresAt, {
        idempotency_key: firstA.key,
        fingerprint: firstA.fp,
      });
      expect(soloReplay.res).toMatchObject({
        ok: true,
        replayed: true,
        request_id: firstA.requestId,
      });

      const soloConflict = await acquireHoldReq(ledger, f, hotA.id, expiresAt, {
        idempotency_key: firstA.key,
        fingerprint: "fp-solo-conflict",
      });
      expect(soloConflict.res).toMatchObject({ ok: false, code: "idempotency_conflict" });

      const afterReplayA = await acquireHoldReq(ledger, f, hotA.id, expiresAt, {
        idempotency_key: "after-solo-a",
        fingerprint: "fp-after-a",
      });
      const afterReplayB = await acquireHoldReq(ledger, f, hotB.id, expiresAt, {
        idempotency_key: "after-solo-b",
        fingerprint: "fp-after-b",
      });
      expect(afterReplayA.res).toMatchObject({ ok: true, replayed: false });
      expect(afterReplayB.res).toMatchObject({ ok: true, replayed: false });

      const [afterRowA] = await db<{ wallet_lease_id: string | null }[]>`
        SELECT wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${afterReplayA.requestId}::uuid
      `;
      const [afterRowB] = await db<{ wallet_lease_id: string | null }[]>`
        SELECT wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${afterReplayB.requestId}::uuid
      `;
      expect(afterRowA?.wallet_lease_id).toBe(leaseA!);
      expect(afterRowB?.wallet_lease_id).toBe(leaseB!);

      const leaseStates = await db<{ id: string; state: string }[]>`
        SELECT id::text, state FROM public.wallet_leases WHERE id IN (${leaseA!}::uuid, ${leaseB!}::uuid)
      `;
      expect(leaseStates.find((l) => l.id === leaseA)?.state).toBe("ACTIVE");
      expect(leaseStates.find((l) => l.id === leaseB)?.state).toBe("ACTIVE");

      await db`UPDATE public.wallet_leases SET expires_at = now() - interval '1 second' WHERE id = ${leaseB!}::uuid`;
      const expiredLeaseReq = await acquireHoldReq(ledger, f, hotB.id, expiresAt, {
        idempotency_key: "after-expired-b",
        fingerprint: "fp-expired-b",
      });
      expect(expiredLeaseReq.res).toMatchObject({ ok: true, replayed: false });
      const [expiredLeaseHold] = await db<{ wallet_lease_id: string | null }[]>`
        SELECT wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${expiredLeaseReq.requestId}::uuid
      `;
      expect(expiredLeaseHold?.wallet_lease_id).toBeNull();

      const toSettle = [
        ...leasedWave.map((w) => ({
          requestId: w.requestId,
          attemptId: w.attemptId,
          acct: w.acct,
        })),
        {
          requestId: intraSameNew[0]!.requestId,
          attemptId: intraSameNew[0]!.attemptId,
          acct: hotA.id,
        },
        {
          requestId: intraDiffNew[0]!.requestId,
          attemptId: intraDiffNew[0]!.attemptId,
          acct: hotB.id,
        },
        { requestId: afterReplayA.requestId, attemptId: afterReplayA.attemptId, acct: hotA.id },
        { requestId: afterReplayB.requestId, attemptId: afterReplayB.attemptId, acct: hotB.id },
        {
          requestId: expiredLeaseReq.requestId,
          attemptId: expiredLeaseReq.attemptId,
          acct: hotB.id,
        },
      ];
      const settled = await Promise.all(
        toSettle.map((item) =>
          settleFlat(ledger, f, item.requestId, item.attemptId, item.acct, "50", "50"),
        ),
      );
      expect(settled.every((r) => r.ok && !r.replayed)).toBe(true);
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }

    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("double-buffered proactive refill acquires a replacement lease while old holds remain in flight and settles both leases in one fast batch", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = createLedgerEngine(db, {
      leaseIdleReleaseMs: 60_000,
      leaseTtlMs: 60_000,
      batchWindowMs: 4,
      maxBatchSize: 64,
    });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    try {
      const account = await f.catalog.upsertBillingAccount({
        name: "double-buffer-wallet",
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      await f.ledger.rechargeSupplier({
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: "double-buffer-sup",
        amount_atoms: "100000000",
      });
      const credit = await f.ledger.creditWallet({
        billing_account_id: account.id,
        currency: "PTS",
        external_ref: "double-buffer-cash",
        amount_atoms: "200000",
        kind: "CASH",
      });

      const warm = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          acquireHoldReq(ledger, f, account.id, expiresAt, {
            idempotency_key: `dbuf-warm-${i}`,
            fingerprint: `fp-dbuf-warm-${i}`,
            customer_atoms: "1000",
            supplier_atoms: "500",
          }),
        ),
      );
      expect(warm.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
      await Promise.all(
        warm.map((w) => settleFlat(ledger, f, w.requestId, w.attemptId, account.id, "500", "500")),
      );

      const initialLeases = await db<{ id: string; remaining_atoms: string }[]>`
        SELECT id::text, remaining_atoms::text
        FROM public.wallet_leases
        WHERE wallet_id = ${credit.wallet_id}::uuid AND state = 'ACTIVE'
      `;
      expect(initialLeases).toHaveLength(1);
      const firstLeaseId = initialLeases[0]!.id;
      const initialGrant = BigInt(initialLeases[0]!.remaining_atoms);
      expect(initialGrant).toBe(98_000n);

      const burnWave = await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          acquireHoldReq(ledger, f, account.id, expiresAt, {
            idempotency_key: `dbuf-burn-${i}`,
            fingerprint: `fp-dbuf-burn-${i}`,
            customer_atoms: "1000",
            supplier_atoms: "500",
          }),
        ),
      );
      expect(burnWave.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
      const burnSettled = await Promise.all(
        burnWave.map((w) =>
          settleFlat(ledger, f, w.requestId, w.attemptId, account.id, "500", "500"),
        ),
      );
      expect(burnSettled.every((r) => r.ok && !r.replayed)).toBe(true);

      const inFlightOld = await Promise.all(
        Array.from({ length: 16 }, (_, i) =>
          acquireHoldReq(ledger, f, account.id, expiresAt, {
            idempotency_key: `dbuf-old-${i}`,
            fingerprint: `fp-dbuf-old-${i}`,
            customer_atoms: "1000",
            supplier_atoms: "500",
          }),
        ),
      );
      expect(inFlightOld.every((h) => h.res.ok && !h.res.replayed)).toBe(true);

      const oldHoldRows = await db<{ request_id: string; wallet_lease_id: string | null }[]>`
        SELECT request_id::text, wallet_lease_id::text
        FROM public.billing_holds
        WHERE request_id = ANY(${inFlightOld.map((h) => h.requestId)}::uuid[])
          AND state = 'HELD'
      `;
      expect(oldHoldRows).toHaveLength(16);
      expect(oldHoldRows.every((r) => r.wallet_lease_id === firstLeaseId)).toBe(true);

      let secondLeaseId: string | undefined;
      const deadline = performance.now() + 3_000;
      while (!secondLeaseId && performance.now() < deadline) {
        const rows = await db<{ id: string }[]>`
          SELECT id::text FROM public.wallet_leases
          WHERE wallet_id = ${credit.wallet_id}::uuid AND state = 'ACTIVE' AND id <> ${firstLeaseId}::uuid
        `;
        secondLeaseId = rows[0]?.id;
        if (!secondLeaseId) await Bun.sleep(10);
      }
      expect(secondLeaseId).toBeDefined();

      const inFlightNew: { requestId: string; attemptId: string }[] = [];
      const extraOld: { requestId: string; attemptId: string }[] = [];
      const switchDeadline = performance.now() + 2_000;
      let probeIdx = 0;
      while (inFlightNew.length < 15 && performance.now() < switchDeadline) {
        const h = await acquireHoldReq(ledger, f, account.id, expiresAt, {
          idempotency_key: `dbuf-new-${probeIdx}`,
          fingerprint: `fp-dbuf-new-${probeIdx}`,
          customer_atoms: "1000",
          supplier_atoms: "500",
        });
        probeIdx++;
        expect(h.res).toMatchObject({ ok: true, replayed: false });
        const [row] = await db<{ wallet_lease_id: string | null }[]>`
          SELECT wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${h.requestId}::uuid
        `;
        if (row?.wallet_lease_id === secondLeaseId) {
          inFlightNew.push({ requestId: h.requestId, attemptId: h.attemptId });
        } else {
          extraOld.push({ requestId: h.requestId, attemptId: h.attemptId });
          await Bun.sleep(5);
        }
      }
      expect(inFlightNew).toHaveLength(15);

      const oldStillHeld = await db<{ count: number }[]>`
        SELECT count(*)::int AS count FROM public.billing_holds
        WHERE request_id = ANY(${inFlightOld.map((h) => h.requestId)}::uuid[])
          AND state = 'HELD' AND wallet_lease_id = ${firstLeaseId}::uuid
      `;
      expect(oldStillHeld[0]?.count).toBe(16);

      const combined = [...inFlightOld, ...extraOld, ...inFlightNew];
      const combinedRes = await Promise.all(
        combined.map((h) =>
          settleFlat(ledger, f, h.requestId, h.attemptId, account.id, "500", "500"),
        ),
      );
      expect(combinedRes.every((r) => r.ok && !r.replayed && r.customer_atoms === "1000")).toBe(
        true,
      );

      const [secondLeaseRow] = await db<{ spent_atoms: string; state: string }[]>`
        SELECT spent_atoms::text, state FROM public.wallet_leases WHERE id = ${secondLeaseId!}::uuid
      `;
      expect(secondLeaseRow?.state).toBe("ACTIVE");
      expect(BigInt(secondLeaseRow?.spent_atoms ?? "0")).toBeGreaterThanOrEqual(15_000n);

      const chargeJournals = await db<
        {
          request_id: string;
          customer_journal_id: string;
          primary_lot_id: string | null;
          lot_allocations: unknown[];
        }[]
      >`
        SELECT request_id::text, customer_journal_id::text, primary_lot_id::text, lot_allocations
        FROM public.billing_charges
        WHERE request_id = ANY(${[...inFlightOld, ...inFlightNew].map((h) => h.requestId)}::uuid[])
      `;
      for (const row of chargeJournals) {
        expect(row.primary_lot_id).toBe(credit.lot_id);
        expect(row.lot_allocations).toEqual([]);
      }
      const queries = createLedgerQueries(db);
      expect(
        (await queries.getRequestBilling(inFlightOld[0]!.requestId)).charge?.lotAllocations,
      ).toEqual([{ lot_id: credit.lot_id, amount_atoms: "1000", refunded_atoms: "0" }]);
      const oldJournals = new Set(
        inFlightOld.map(
          (h) => chargeJournals.find((c) => c.request_id === h.requestId)!.customer_journal_id,
        ),
      );
      const newJournals = new Set(
        inFlightNew.map(
          (h) => chargeJournals.find((c) => c.request_id === h.requestId)!.customer_journal_id,
        ),
      );
      expect(oldJournals.size).toBe(1);
      expect(newJournals.size).toBe(1);
      expect([...oldJournals][0]).not.toBe([...newJournals][0]);

      const overflowWave = await Promise.all(
        Array.from({ length: 25 }, (_, i) =>
          acquireHoldReq(ledger, f, account.id, expiresAt, {
            idempotency_key: `dbuf-overflow-${i}`,
            fingerprint: `fp-dbuf-overflow-${i}`,
            customer_atoms: "1000",
            supplier_atoms: "500",
          }),
        ),
      );
      expect(overflowWave.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
      const overflowSettled = await Promise.all(
        overflowWave.map((w) =>
          settleFlat(ledger, f, w.requestId, w.attemptId, account.id, "500", "500"),
        ),
      );
      expect(overflowSettled.every((r) => r.ok && !r.replayed)).toBe(true);

      const [billed] = await db<{ total: string }[]>`
        SELECT sum(customer_atoms)::text AS total
        FROM public.billing_charges
        WHERE billing_account_id = ${account.id}::uuid
      `;
      expect(BigInt(billed!.total)).toBeGreaterThan(initialGrant);
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }

    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));

test("SERVICE_POINTS wallets never acquire wallet leases for idempotent or non-idempotent requests and consume new GRANT lots before CASH lots", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const inference = createLedgerEngine(db, {
      leaseIdleReleaseMs: 60_000,
      leaseTtlMs: 60_000,
      batchWindowMs: 4,
      maxBatchSize: 64,
    });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    try {
      const customer = await f.catalog.upsertBillingAccount({
        name: "service-points-no-lease",
        currency: SERVICE_POINTS,
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      const price = await f.catalog.createPriceVersion({
        side: "CUSTOMER",
        currency: SERVICE_POINTS,
        basis: "PROVIDER_USAGE",
        rates: f.flatBillingPrice.rates,
      });
      const cash = await f.ledger.creditWallet({
        billing_account_id: customer.id,
        currency: SERVICE_POINTS,
        external_ref: `points-order:${crypto.randomUUID()}`,
        amount_atoms: "100000000",
        kind: "CASH",
      });
      await f.ledger.rechargeSupplier({
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: "points-no-lease-sup",
        amount_atoms: "100000000",
      });

      const warm = await Promise.all([
        ...Array.from({ length: 16 }, () =>
          acquireHoldReq(inference, f, customer.id, expiresAt, {
            currency: SERVICE_POINTS,
            customer_price_version_id: price.id,
            idempotency_key: null,
          }),
        ),
        ...Array.from({ length: 16 }, (_, i) =>
          acquireHoldReq(inference, f, customer.id, expiresAt, {
            currency: SERVICE_POINTS,
            customer_price_version_id: price.id,
            idempotency_key: `pts-warm-idem-${i}`,
            fingerprint: `fp-pts-warm-${i}`,
          }),
        ),
      ]);
      expect(warm.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
      const warmSettled = await Promise.all(
        warm.map((w) =>
          settleFlat(
            inference,
            f,
            w.requestId,
            w.attemptId,
            customer.id,
            "50",
            "50",
            SERVICE_POINTS,
            price.id,
          ),
        ),
      );
      expect(warmSettled.every((r) => r.ok && !r.replayed)).toBe(true);

      expect(
        await db`SELECT count(*)::int AS n FROM public.wallet_leases WHERE wallet_id = ${cash.wallet_id}::uuid`,
      ).toEqual([{ n: 0 }]);

      const grant = await f.ledger.creditWallet({
        billing_account_id: customer.id,
        currency: SERVICE_POINTS,
        external_ref: `points-bonus:${crypto.randomUUID()}`,
        amount_atoms: "150",
        kind: "GRANT",
      });

      const idemReq = await acquireHoldReq(inference, f, customer.id, expiresAt, {
        currency: SERVICE_POINTS,
        customer_price_version_id: price.id,
        idempotency_key: "pts-grant-first-idem",
        fingerprint: "fp-pts-grant-first",
      });
      expect(idemReq.res).toMatchObject({ ok: true, replayed: false });
      expect(
        await settleFlat(
          inference,
          f,
          idemReq.requestId,
          idemReq.attemptId,
          customer.id,
          "100",
          "0",
          SERVICE_POINTS,
          price.id,
        ),
      ).toMatchObject({ ok: true, customer_atoms: "100" });

      const nonIdemReq = await acquireHoldReq(inference, f, customer.id, expiresAt, {
        currency: SERVICE_POINTS,
        customer_price_version_id: price.id,
        idempotency_key: null,
      });
      expect(nonIdemReq.res).toMatchObject({ ok: true, replayed: false });
      expect(
        await settleFlat(
          inference,
          f,
          nonIdemReq.requestId,
          nonIdemReq.attemptId,
          customer.id,
          "100",
          "0",
          SERVICE_POINTS,
          price.id,
        ),
      ).toMatchObject({ ok: true, customer_atoms: "100" });

      const queries = createLedgerQueries(db);
      const [firstCharge] = await db<
        {
          primary_lot_id: string | null;
          lot_allocations: { lot_id: string; amount_atoms: string; refunded_atoms: string }[];
        }[]
      >`
        SELECT primary_lot_id::text, lot_allocations FROM public.billing_charges WHERE request_id = ${idemReq.requestId}::uuid
      `;
      expect(firstCharge?.primary_lot_id).toBeNull();
      expect(firstCharge?.lot_allocations).toEqual([
        { lot_id: grant.lot_id, amount_atoms: "100", refunded_atoms: "0" },
      ]);
      expect((await queries.getRequestBilling(idemReq.requestId)).charge?.lotAllocations).toEqual([
        { lot_id: grant.lot_id, amount_atoms: "100", refunded_atoms: "0" },
      ]);

      const [secondCharge] = await db<
        {
          primary_lot_id: string | null;
          lot_allocations: { lot_id: string; amount_atoms: string; refunded_atoms: string }[];
        }[]
      >`
        SELECT primary_lot_id::text, lot_allocations FROM public.billing_charges WHERE request_id = ${nonIdemReq.requestId}::uuid
      `;
      expect(secondCharge?.primary_lot_id).toBeNull();
      expect(secondCharge?.lot_allocations).toEqual([
        { lot_id: grant.lot_id, amount_atoms: "50", refunded_atoms: "0" },
        { lot_id: cash.lot_id, amount_atoms: "50", refunded_atoms: "0" },
      ]);
      expect(
        (await queries.getRequestBilling(nonIdemReq.requestId)).charge?.lotAllocations,
      ).toEqual([
        { lot_id: grant.lot_id, amount_atoms: "50", refunded_atoms: "0" },
        { lot_id: cash.lot_id, amount_atoms: "50", refunded_atoms: "0" },
      ]);

      expect(
        await db`SELECT count(*)::int AS n FROM public.wallet_leases WHERE wallet_id = ${cash.wallet_id}::uuid`,
      ).toEqual([{ n: 0 }]);
      expect(
        await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE wallet_id = ${cash.wallet_id}::uuid AND wallet_lease_id IS NOT NULL`,
      ).toEqual([{ n: 0 }]);
    } finally {
      await inference.drain();
      await f.ledger.drain();
    }

    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  }));
