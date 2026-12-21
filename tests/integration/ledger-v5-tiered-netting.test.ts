import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  createLedgerQueries,
  fastUuid,
  type AcquireHoldInput,
  type CommitTerminalInput,
  type InferenceAttemptWrite,
  type InferenceRequestLog,
} from "@gateway/ledger";
import { Lifecycle } from "@gateway/runtime";
import {
  createPublicRequestLogging,
  publicRequestLog,
} from "../../apps/gateway/src/inference-request-log.ts";
import { expandIncomingOutboxEvents } from "../../apps/console-api/src/outbox-batch.ts";
import { walletLane } from "../../packages/ledger/src/funds.ts";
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

async function activeLeaseCounts(db: SQL) {
  const [row] = await db<{ wallet: number; supplier: number }[]>`
    SELECT
      (SELECT count(*)::int FROM public.wallet_leases WHERE state = 'ACTIVE') AS wallet,
      (SELECT count(*)::int FROM public.supplier_leases WHERE state = 'ACTIVE') AS supplier
  `;
  return row!;
}

async function holdCount(db: SQL, ids: string[]) {
  const [row] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ANY(${ids}::uuid[])
  `;
  return row!.n;
}

async function fundAccount(
  f: Fixture,
  acctId: string,
  ref: string,
  walletAtoms: string,
  supplierAtoms = "1000000",
) {
  const credit = await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "PTS",
    external_ref: `${ref}-cash`,
    amount_atoms: walletAtoms,
    kind: "CASH",
  });
  await f.ledger.rechargeSupplier({
    account_id: f.accountA.id,
    currency: "USD",
    external_ref: `${ref}-sup`,
    amount_atoms: supplierAtoms,
  });
  return credit;
}

async function acquireReq(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const requestId = overrides.request_id ?? fastUuid();
  const attemptId = overrides.attempt_id ?? crypto.randomUUID();
  const res = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: acctId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "fp-tiered",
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
  outputTokens: string,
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

function usageDiag(
  req: { requestId: string; attemptId: string },
  channel: string,
  estimated = false,
): InferenceAttemptWrite {
  return {
    attempt_id: req.attemptId,
    request_id: req.requestId,
    write_version: 1,
    details: {
      order: 1,
      channel,
      billing_usage: estimated
        ? { status: "complete", source: "estimated", estimated_dimensions: ["output_tokens"] }
        : { status: "complete", source: "observed" },
    },
  };
}

async function primeLeases(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  expiresAt: string,
  customerAtoms = "200",
  supplierAtoms = "100",
) {
  const warm = await Promise.all(
    Array.from({ length: 4 }, () =>
      acquireReq(ledger, f, acctId, expiresAt, {
        customer_atoms: customerAtoms,
        supplier_atoms: supplierAtoms,
      }),
    ),
  );
  expect(warm.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
  const settled = await Promise.all(warm.map((w) => settleReq(ledger, f, w, acctId, "60", "60")));
  expect(settled.every((r) => r.ok && !r.replayed)).toBe(true);
}

function fastEngine(db: SQL, overrides: Parameters<typeof createLedgerEngine>[1] = {}) {
  return createLedgerEngine(db, {
    reservationMode: "leased_fast",
    leasedFastMinHeadroomMultiplier: 10,
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
    batchWindowMs: 2,
    maxBatchSize: 64,
    ...overrides,
  });
}

async function withFastTest(
  opts: Parameters<typeof createLedgerEngine>[1],
  run: (ctx: { db: SQL; f: Fixture; ledger: Ledger; expiresAt: string }) => Promise<void>,
) {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const ledger = fastEngine(db, opts);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    try {
      await run({ db, f, ledger, expiresAt });
    } finally {
      await ledger.drain();
      await f.ledger.drain();
    }
    expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
}

async function acquireUnmaterialized(
  db: SQL,
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const req = await acquireReq(ledger, f, acctId, expiresAt, overrides);
  expect(req.res).toMatchObject({ ok: true, replayed: false });
  expect(await holdCount(db, [req.requestId])).toBe(0);
  return req;
}

test("leased_fast happy path writes zero billing_holds, respects compactSettlementEvidence, updates getRoutingCostReport, and preserves conservation", () =>
  withFastTest({ compactSettlementEvidence: true }, async ({ db, f, ledger, expiresAt }) => {
    const queries = createLedgerQueries(db);
    const reportFrom = new Date(Date.now() - 5_000);

    await fundAccount(f, f.billingAccount.id, "fast-happy", "1000000");
    await primeLeases(ledger, f, f.billingAccount.id, expiresAt);
    const primedLeases = await activeLeaseCounts(db);
    expect(primedLeases.wallet).toBeGreaterThanOrEqual(1);
    expect(primedLeases.supplier).toBeGreaterThanOrEqual(1);

    const cleanWave = await Promise.all(
      Array.from({ length: 12 }, () => acquireReq(ledger, f, f.billingAccount.id, expiresAt)),
    );
    expect(cleanWave.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
    const estReq = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);

    const allFastIds = [...cleanWave.map((w) => w.requestId), estReq.requestId];
    expect(await holdCount(db, allFastIds)).toBe(0);

    const cleanSettled = await Promise.all(
      cleanWave.map((w) =>
        settleReq(ledger, f, w, f.billingAccount.id, "60", "60", {
          diagnostics: usageDiag(w, f.channelA.name, false),
        }),
      ),
    );
    expect(
      cleanSettled.every(
        (r) => r.ok && !r.replayed && r.customer_atoms === "120" && r.supplier_cost_atoms === "60",
      ),
    ).toBe(true);

    const estSettled = await settleReq(ledger, f, estReq, f.billingAccount.id, "40", "40", {
      diagnostics: usageDiag(estReq, f.channelA.name, true),
    });
    expect(estSettled).toMatchObject({
      ok: true,
      replayed: false,
      customer_atoms: "80",
      supplier_cost_atoms: "40",
    });
    expect(await holdCount(db, allFastIds)).toBe(0);

    const charges = await db<
      { id: string; request_id: string; customer_atoms: string; supplier_cost_atoms: string }[]
    >`SELECT id::text, request_id::text, customer_atoms::text, supplier_cost_atoms::text FROM public.billing_charges WHERE request_id = ANY(${allFastIds}::uuid[])`;
    expect(charges).toHaveLength(13);
    const totalFastCust = charges.reduce((sum, c) => sum + BigInt(c.customer_atoms), 0n);
    const totalFastSup = charges.reduce((sum, c) => sum + BigInt(c.supplier_cost_atoms), 0n);
    expect(totalFastCust).toBe(12n * 120n + 80n);
    expect(totalFastSup).toBe(12n * 60n + 40n);

    const cleanChargeIds = charges
      .filter((c) => c.request_id !== estReq.requestId)
      .map((c) => c.id);
    const estChargeId = charges.find((c) => c.request_id === estReq.requestId)!.id;
    const [evCounts] = await db<
      {
        clean_bases: number;
        est_bases: number;
        clean_diags: number;
        est_diags: number;
        outbox: number;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM public.billing_charge_settlement_bases WHERE charge_id = ANY(${cleanChargeIds}::uuid[])) AS clean_bases,
        (SELECT count(*)::int FROM public.billing_charge_settlement_bases WHERE charge_id = ${estChargeId}::uuid) AS est_bases,
        (SELECT count(*)::int FROM public.inference_attempt_diagnostics WHERE request_id = ANY(${cleanWave.map((w) => w.requestId)}::uuid[])) AS clean_diags,
        (SELECT count(*)::int FROM public.inference_attempt_diagnostics WHERE request_id = ${estReq.requestId}::uuid) AS est_diags,
        (SELECT count(*)::int FROM public.outbox_events WHERE kind = 'billing.settled' AND request_id = ANY(${allFastIds}::uuid[])) AS outbox
    `;
    expect(evCounts).toEqual({
      clean_bases: 0,
      est_bases: 1,
      clean_diags: 0,
      est_diags: 1,
      outbox: 13,
    });

    const [ledgerTotals] = await db<{ rev: string; exp: string }[]>`
      SELECT
        coalesce(sum(atoms) FILTER (WHERE side = 'CUSTOMER' AND account = 'system:revenue'), 0)::text AS rev,
        coalesce(sum(atoms) FILTER (WHERE side = 'SUPPLIER' AND account = 'upstream:expense'), 0)::text AS exp
      FROM public.ledger_entries
    `;
    expect(BigInt(ledgerTotals!.rev)).toBe(4n * 120n + totalFastCust);
    expect(BigInt(ledgerTotals!.exp)).toBe(4n * 60n + totalFastSup);

    const report = await queries.getRoutingCostReport({
      model: "gpt-4o",
      from: reportFrom,
      to: new Date(Date.now() + 5_000),
    });
    expect(report.cohort_requests).toBe(17);
    expect(report.currencies).toEqual([
      {
        currency: "USD",
        supplier_cost_atoms: (4n * 60n + totalFastSup).toString(),
        unknown_reserved_atoms: "0",
        unknown_attempts: 0,
        unknown_attempts_without_reconciliation_start: 0,
        oldest_unknown_reconciliation_age_ms: null,
      },
    ]);

    expect((await queries.listCharges({ billing_account_id: f.billingAccount.id })).total).toBe(17);
    const reqBilling = await queries.getRequestBilling(cleanWave[0]!.requestId, true);
    expect(reqBilling.hold).toBeNull();
    expect(reqBilling.charge?.requestId).toBe(cleanWave[0]!.requestId);
    expect(reqBilling.entries.length).toBeGreaterThanOrEqual(2);
    const summary = await queries.getFinanceSummary({ billing_account_id: f.billingAccount.id });
    expect(summary.by_currency.find((r) => r.currency === "PTS")?.charge_count).toBe(17);
  }));

test("leased_fast automatically downgrades to strict when freeInMemory falls below minHeadroomMultiplier and never overdrafts", () =>
  withFastTest({}, async ({ db, f, ledger, expiresAt }) => {
    await fundAccount(f, f.billingAccount.id, "headroom", "20000", "500000");
    await primeLeases(ledger, f, f.billingAccount.id, expiresAt, "100", "50");

    const fastOk = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt, {
      customer_atoms: "500",
      supplier_atoms: "100",
    });
    const downgraded = await acquireReq(ledger, f, f.billingAccount.id, expiresAt, {
      customer_atoms: "2000",
      supplier_atoms: "100",
    });
    expect(downgraded.res).toMatchObject({ ok: true, replayed: false });
    expect(await holdCount(db, [downgraded.requestId])).toBe(1);

    const overdraft = await acquireReq(ledger, f, f.billingAccount.id, expiresAt, {
      customer_atoms: "50000",
      supplier_atoms: "100",
    });
    expect(overdraft.res).toMatchObject({ ok: false, code: "insufficient_balance" });

    expect(await settleReq(ledger, f, fastOk, f.billingAccount.id, "50", "50")).toMatchObject({
      ok: true,
      outcome: "SETTLED",
    });
    expect(await settleReq(ledger, f, downgraded, f.billingAccount.id, "50", "50")).toMatchObject({
      ok: true,
      outcome: "SETTLED",
    });
  }));

test("inference_risk_limits enforces budget both via refreshRiskLimits downgrade and mid-flight DB guard", () =>
  withFastTest({ riskLimitsCacheMs: 60_000 }, async ({ db, f, ledger, expiresAt }) => {
    const setRiskLimit = (maxExposure: number, maxRequest: number) => db`
      INSERT INTO public.inference_risk_limits (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms, cost_since)
      VALUES ('PLATFORM', '*', 'USD', 'ENFORCE', ${maxExposure}, ${maxRequest}, now())
    `;
    await fundAccount(f, f.billingAccount.id, "risk", "1000000");
    await primeLeases(ledger, f, f.billingAccount.id, expiresAt);

    const midFlightOk = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);
    await setRiskLimit(150, 100);
    expect(await settleReq(ledger, f, midFlightOk, f.billingAccount.id, "60", "60")).toMatchObject({
      ok: true,
      outcome: "SETTLED",
      supplier_cost_atoms: "60",
    });
    expect(
      await db`SELECT state FROM public.billing_holds WHERE request_id = ${midFlightOk.requestId}::uuid`,
    ).toEqual([{ state: "SETTLED" }]);
    expect((await acquireReq(ledger, f, f.billingAccount.id, expiresAt)).res).toMatchObject({
      ok: false,
      code: "risk_budget_exhausted",
    });

    await db`DELETE FROM public.inference_risk_limits`;
    expect(await ledger.refreshRiskLimits()).toBe(false);
    const fastAgain = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);
    expect(await settleReq(ledger, f, fastAgain, f.billingAccount.id, "40", "40")).toMatchObject({
      ok: true,
      outcome: "SETTLED",
    });

    await setRiskLimit(50, 50);
    expect(await ledger.refreshRiskLimits()).toBe(true);
    expect((await acquireReq(ledger, f, f.billingAccount.id, expiresAt)).res).toMatchObject({
      ok: false,
      code: "risk_budget_exhausted",
    });

    const underLimit = await acquireReq(ledger, f, f.billingAccount.id, expiresAt, {
      customer_atoms: "100",
      supplier_atoms: "40",
    });
    expect(underLimit.res).toMatchObject({ ok: true, replayed: false });
    expect(await holdCount(db, [underLimit.requestId])).toBe(1);
    expect(await settleReq(ledger, f, underLimit, f.billingAccount.id, "20", "20")).toMatchObject({
      ok: true,
      outcome: "SETTLED",
    });

    await db`DELETE FROM public.inference_risk_limits`;
    expect(await ledger.refreshRiskLimits()).toBe(false);
    const midFlightOver = await acquireUnmaterialized(
      db,
      ledger,
      f,
      f.billingAccount.id,
      expiresAt,
    );
    await setRiskLimit(50, 50);
    expect(
      await settleReq(ledger, f, midFlightOver, f.billingAccount.id, "60", "60"),
    ).toMatchObject({ ok: false, code: "invalid_state" });
    expect(
      await db`SELECT count(*)::int AS n FROM public.billing_charges WHERE request_id = ${midFlightOver.requestId}::uuid`,
    ).toEqual([{ n: 0 }]);
    expect(await ledger.releaseHold(midFlightOver.requestId)).toBe(true);
  }));

test("leased_fast clean pre-dispatch release writes zero billing_holds while switch, markUnknown, rememberProviderRequestId, and overrun materialize cleanly", () =>
  withFastTest({}, async ({ db, f, ledger, expiresAt }) => {
    await fundAccount(f, f.billingAccount.id, "mat", "1000000");
    await f.ledger.rechargeSupplier({
      account_id: f.accountB.id,
      currency: "USD",
      external_ref: "mat-sup-b",
      amount_atoms: "1000000",
    });
    await primeLeases(ledger, f, f.billingAccount.id, expiresAt);

    const rel = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);
    expect(await ledger.releaseHold(rel.requestId)).toBe(true);
    expect(await holdCount(db, [rel.requestId])).toBe(0);

    const sw = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);
    const nextAttemptId = crypto.randomUUID();
    expect(
      await ledger.switchSupplierAttempt({
        request_id: sw.requestId,
        failed_attempt_id: sw.attemptId,
        failed_outcome: "FAILED",
        next_attempt_id: nextAttemptId,
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "100",
      }),
    ).toMatchObject({ ok: true });
    expect(
      await db`SELECT state FROM public.billing_holds WHERE request_id = ${sw.requestId}::uuid`,
    ).toEqual([{ state: "HELD" }]);
    expect(
      await settleReq(
        ledger,
        f,
        { requestId: sw.requestId, attemptId: nextAttemptId },
        f.billingAccount.id,
        "60",
        "60",
        { channel_id: f.channelB.id },
      ),
    ).toMatchObject({ ok: true, outcome: "SETTLED", customer_atoms: "120" });

    const unk = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);
    expect(
      await ledger.markUnknown(
        unk.requestId,
        new Map([[unk.attemptId, "prov-unk-1"]]),
        "upstream_outcome_unobserved",
      ),
    ).toBe(true);
    expect(
      await db`SELECT state, supplier_holds->0->>'provider_request_id' AS prov FROM public.billing_holds WHERE request_id = ${unk.requestId}::uuid`,
    ).toEqual([{ state: "UNKNOWN", prov: "prov-unk-1" }]);
    await ledger.resolveRequest({
      request_id: unk.requestId,
      action: "RELEASE",
      reason: "cleanup",
      actor: "tester",
    });

    const rem = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);
    await ledger.rememberProviderRequestId(rem.requestId, rem.attemptId, "prov-rem-1");
    expect(
      await db`SELECT supplier_holds->0->>'provider_request_id' AS prov FROM public.billing_holds WHERE request_id = ${rem.requestId}::uuid`,
    ).toEqual([{ prov: "prov-rem-1" }]);
    expect(await settleReq(ledger, f, rem, f.billingAccount.id, "50", "50")).toMatchObject({
      ok: true,
      outcome: "SETTLED",
    });

    const over = await acquireUnmaterialized(db, ledger, f, f.billingAccount.id, expiresAt);
    expect(await settleReq(ledger, f, over, f.billingAccount.id, "200", "150")).toMatchObject({
      ok: true,
      outcome: "SETTLED",
      customer_atoms: "350",
      funded_atoms: "350",
      debt_atoms: "0",
      supplier_cost_atoms: "175",
    });
    expect(
      await db`SELECT state FROM public.billing_holds WHERE request_id = ${over.requestId}::uuid`,
    ).toEqual([{ state: "SETTLED" }]);
  }));

test("leased_fast crash simulation returns all unused lease atoms on Worker sweepExpiredLeases with clean conservation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const crashed = fastEngine(db);
    const worker = createLedgerEngine(db, { enableLeases: false });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    try {
      const credit = await fundAccount(f, f.billingAccount.id, "crash", "500000", "500000");
      await primeLeases(crashed, f, f.billingAccount.id, expiresAt);

      const abandoned = await Promise.all(
        Array.from({ length: 5 }, () => acquireReq(crashed, f, f.billingAccount.id, expiresAt)),
      );
      expect(abandoned.every((a) => a.res.ok && !a.res.replayed)).toBe(true);
      expect(
        await holdCount(
          db,
          abandoned.map((a) => a.requestId),
        ),
      ).toBe(0);

      const beforeSweep = await activeLeaseCounts(db);
      expect(beforeSweep.wallet).toBeGreaterThanOrEqual(1);
      expect(beforeSweep.supplier).toBeGreaterThanOrEqual(1);

      await db`UPDATE public.wallet_leases SET expires_at = now() - interval '1 second' WHERE state = 'ACTIVE'`;
      await db`UPDATE public.supplier_leases SET expires_at = now() - interval '1 second' WHERE state = 'ACTIVE'`;

      expect(await worker.sweepExpiredLeases()).toBeGreaterThanOrEqual(2);
      expect(await activeLeaseCounts(db)).toEqual({ wallet: 0, supplier: 0 });

      const [walletRow] = await db<{ available_atoms: string; reserved_atoms: string }[]>`
        SELECT available_atoms::text, reserved_atoms::text FROM public.wallets WHERE id = ${credit.wallet_id}::uuid
      `;
      expect(walletRow!.reserved_atoms).toBe("0");
      expect(BigInt(walletRow!.available_atoms)).toBe(500_000n - 4n * 120n);
      expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
    } finally {
      await crashed.drain();
      await worker.drain();
      await f.ledger.drain();
    }
  }));

test("OUTBOX_COALESCING_MODE=batch emits one billing.settled_batch per shard matching every charge exactly", () =>
  withFastTest(
    { outboxCoalescingMode: "batch", batchWindowMs: 15 },
    async ({ db, f, ledger, expiresAt }) => {
      const shardOf = async (id: string) =>
        (await db<{ shard: number }[]>`SELECT public.outbox_shard(${id}::uuid)::int AS shard`)[0]!
          .shard;
      const lane1 = walletLane(f.billingAccount.id);
      const shard1 = await shardOf(f.billingAccount.id);
      let acct2Id = crypto.randomUUID();
      let shard2 = shard1;
      for (let i = 0; i < 512; i++) {
        const candidate = crypto.randomUUID();
        if (walletLane(candidate) !== lane1) continue;
        const candidateShard = await shardOf(candidate);
        if (candidateShard !== shard1) {
          acct2Id = candidate;
          shard2 = candidateShard;
          break;
        }
      }
      expect(shard2).not.toBe(shard1);
      await f.catalog.upsertBillingAccount({
        id: acct2Id,
        name: "batch-outbox-acct-2",
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      await fundAccount(f, f.billingAccount.id, "batch-ob-1", "1000000");
      await f.ledger.creditWallet({
        billing_account_id: acct2Id,
        currency: "PTS",
        external_ref: "batch-ob-2-cash",
        amount_atoms: "1000000",
        kind: "CASH",
      });
      await primeLeases(ledger, f, f.billingAccount.id, expiresAt);
      await primeLeases(ledger, f, acct2Id, expiresAt);
      await db`DELETE FROM public.outbox_events`;

      const holds = await Promise.all([
        acquireReq(ledger, f, f.billingAccount.id, expiresAt),
        acquireReq(ledger, f, f.billingAccount.id, expiresAt),
        acquireReq(ledger, f, acct2Id, expiresAt),
        acquireReq(ledger, f, acct2Id, expiresAt),
      ]);
      expect(holds.every((h) => h.res.ok && !h.res.replayed)).toBe(true);
      expect(
        await holdCount(
          db,
          holds.map((h) => h.requestId),
        ),
      ).toBe(0);

      const specs = [
        { h: holds[0]!, acct: f.billingAccount.id, inT: "40", outT: "20" },
        { h: holds[1]!, acct: f.billingAccount.id, inT: "60", outT: "30" },
        { h: holds[2]!, acct: acct2Id, inT: "50", outT: "10" },
        { h: holds[3]!, acct: acct2Id, inT: "70", outT: "30" },
      ];
      const settled = await Promise.all(
        specs.map((s) => settleReq(ledger, f, s.h, s.acct, s.inT, s.outT)),
      );
      expect(settled.every((r) => r.ok && !r.replayed)).toBe(true);

      const events = await db<
        {
          seq: string;
          event_id: string;
          shard: number;
          kind: string;
          request_id: string | null;
          billing_account_id: string | null;
          payload: {
            version: number;
            count: number;
            dict: Record<string, unknown[]>;
            rows: unknown[][];
          };
        }[]
      >`SELECT seq::text, event_id::text, shard::int AS shard, kind, request_id::text, billing_account_id::text, payload FROM public.outbox_events ORDER BY seq ASC`;
      expect(events.length).toBeGreaterThanOrEqual(2);
      expect(events.every((e) => e.kind === "billing.settled_batch" && e.request_id === null)).toBe(
        true,
      );
      const shardsSeen = new Set(events.map((e) => e.shard));
      expect(shardsSeen.has(shard1)).toBe(true);
      expect(shardsSeen.has(shard2)).toBe(true);
      for (const e of events) {
        expect(e.payload.version).toBe(2);
        expect(e.payload.count).toBe(e.payload.rows.length);
        expect(Array.isArray(e.payload.dict.accounts) && Array.isArray(e.payload.dict.usages)).toBe(
          true,
        );
      }

      const expanded = expandIncomingOutboxEvents(events);
      expect(expanded).toHaveLength(4);

      const dbCharges = await db<
        {
          id: string;
          request_id: string;
          billing_account_id: string;
          customer_atoms: string;
          supplier_cost_atoms: string;
          outcome: string;
        }[]
      >`SELECT id::text, request_id::text, billing_account_id::text, customer_atoms::text, supplier_cost_atoms::text, outcome FROM public.billing_charges WHERE request_id = ANY(${holds.map((h) => h.requestId)}::uuid[])`;
      expect(dbCharges).toHaveLength(4);
      for (const ch of dbCharges) {
        const match = expanded.find((x) => x.request_id === ch.request_id);
        expect(match?.kind).toBe("billing.settled");
        expect(match?.payload).toMatchObject({
          charge_id: ch.id,
          request_id: ch.request_id,
          billing_account_id: ch.billing_account_id,
          customer_atoms: ch.customer_atoms,
          funded_atoms: ch.customer_atoms,
          debt_atoms: "0",
          supplier_cost_atoms: ch.supplier_cost_atoms,
          outcome: ch.outcome,
        });
      }
    },
  ));

const mkAttempt = (channel: string, status: number, error_code: string | null = null) => ({
  id: crypto.randomUUID(),
  channel,
  status,
  error_code,
  error_message: null,
});

function makeTestLogRow(
  requestId: string,
  overrides: Partial<InferenceRequestLog> = {},
): InferenceRequestLog {
  return {
    request_id: requestId,
    billing_request_id: requestId,
    billing_account_id: null,
    api_key_id: null,
    enterprise_member_id: null,
    started_at: new Date().toISOString(),
    duration_ms: 5,
    operation: "chat",
    model: "gpt-4o",
    channel: "chan-a",
    status: 200,
    error_code: null,
    error_message: null,
    attempts: [mkAttempt("chan-a", 200)],
    diagnostics: { outcome: "succeeded", client_http_status: 200, client_transport: "http" },
    ...overrides,
  };
}

test("createPublicRequestLogging implements async and errors_only modes accurately", async () => {
  const asyncStarts: string[] = [];
  const asyncRecords: string[] = [];
  let releaseWrite!: () => void;
  const blockedWrite = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  const asyncLifecycle = new Lifecycle(16);
  const asyncLog = createPublicRequestLogging(
    {
      start: async (r) => void asyncStarts.push(r.request_id),
      record: async (r) => {
        await blockedWrite;
        asyncRecords.push(r.request_id);
      },
      cancelBeforeDelivery: async () => {},
    },
    asyncLifecycle,
    [],
    undefined,
    "async",
  );
  const reqAsync = new Request("http://gw.local/v1/chat/completions", { method: "POST" });
  const resAsync = await asyncLog(reqAsync, { operation: "chat", protocol: "chat" }, () => {
    const log = publicRequestLog(reqAsync)!;
    log.record(makeTestLogRow(log.id));
    return new Response("ok", { status: 200 });
  });
  expect(resAsync.status).toBe(200);
  expect(asyncStarts).toHaveLength(0);
  expect(asyncRecords).toHaveLength(0);
  releaseWrite();
  expect(await asyncLifecycle.drain(1000)).toBe(true);
  expect(asyncRecords).toHaveLength(1);

  const errStarts: string[] = [];
  const errRecords: InferenceRequestLog[] = [];
  const errLog = createPublicRequestLogging(
    {
      start: async (r) => void errStarts.push(r.request_id),
      record: async (row) => void errRecords.push(row),
      cancelBeforeDelivery: async () => {},
    },
    new Lifecycle(16),
    [],
    undefined,
    "errors_only",
  );
  const runErr = (
    status: number,
    rowOverrides?: Partial<InferenceRequestLog>,
    estimated?: boolean,
  ) => {
    const req = new Request("http://gw.local/v1/chat/completions", { method: "POST" });
    return errLog(req, { operation: "chat", protocol: "chat" }, () => {
      const log = publicRequestLog(req)!;
      const attempts =
        estimated === undefined
          ? undefined
          : [usageDiag({ requestId: log.id, attemptId: crypto.randomUUID() }, "chan-a", estimated)];
      log.record(makeTestLogRow(log.id, { status, ...rowOverrides }), attempts);
      return new Response("body", { status });
    });
  };

  await runErr(200, undefined, false);
  expect(errStarts).toHaveLength(0);
  expect(errRecords).toHaveLength(0);
  await runErr(502, { error_code: "upstream_error" });
  expect(errRecords).toHaveLength(1);
  await runErr(200, {
    attempts: [mkAttempt("chan-a", 500, "upstream_500"), mkAttempt("chan-b", 200)],
  });
  expect(errRecords).toHaveLength(2);
  await runErr(200, undefined, true);
  expect(errRecords).toHaveLength(3);
  expect(errStarts).toHaveLength(0);
});
