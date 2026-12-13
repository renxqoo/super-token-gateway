import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import {
  acquireChatHold,
  makeChatCommit,
  seedFixture,
  warmChatLeases,
  withLedgerDb,
} from "./ledger-fixture.ts";

const refusal = { ok: false, code: "risk_budget_exhausted" };

async function funded(db: Parameters<typeof seedFixture>[0]) {
  const f = await seedFixture(db);
  await f.ledger.creditWallet({
    billing_account_id: f.billingAccount.id,
    currency: "PTS",
    external_ref: "risk",
    amount_atoms: "1000000",
    kind: "CASH",
  });
  const expiry = new Date(Date.now() + 60_000).toISOString();
  const hold = (atoms: number, ledger = f.ledger) =>
    acquireChatHold(ledger, f, f.billingAccount.id, expiry, { supplier_atoms: String(atoms) });
  return { f, hold, expiry };
}

test.each(["PLATFORM", "SUPPLIER", "BILLING_ACCOUNT"])(
  "symptom: %s allows one atom above the combined unknown and settled supplier costs",
  (scope) =>
    withLedgerDb(async (db) => {
      const { f, hold } = await funded(db);
      const id =
        scope === "PLATFORM" ? "*" : scope === "SUPPLIER" ? f.accountA.id : f.billingAccount.id;
      const pending = await hold(23);
      expect(pending.res.ok).toBe(true);
      expect(await f.ledger.markUnknown(pending.requestId)).toBe(true);
      await db`INSERT INTO public.inference_risk_limits
      (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms)
      VALUES (${scope}, ${id}, 'USD', 'ENFORCE', 123, 123)`;
      const accepted = await hold(100);
      expect(accepted.res.ok).toBe(true);
      expect((await hold(1)).res).toMatchObject(refusal);
      const commit = makeChatCommit(f, accepted.requestId, accepted.attemptId, f.billingAccount.id);
      expect(await f.ledger.commitTerminal(commit)).toMatchObject({
        ok: true,
        supplier_cost_atoms: "50",
      });
      expect((await hold(51)).res).toMatchObject(refusal);
      const last = await hold(50);
      expect(last.res.ok).toBe(true);
      expect((await hold(1)).res).toMatchObject(refusal);
      await f.ledger.releaseHold(last.requestId);
      expect((await hold(50)).res.ok).toBe(true);
    }),
);

test.each([{ leases: false }, { leases: true }])(
  "symptom: a rejected hold poisons its batch or leaves funds reserved with leases $leases",
  ({ leases }) =>
    withLedgerDb(async (db) => {
      const { f, hold, expiry } = await funded(db);
      const ledger = createLedgerEngine(db, {
        enableLeases: leases,
        batchWindowMs: 5,
        maxBatchSize: 32,
      });
      try {
        if (leases) {
          await ledger.rechargeSupplier({
            account_id: f.accountA.id,
            currency: "USD",
            amount_atoms: "500000000",
            external_ref: "lease-batch",
          });
          await warmChatLeases(ledger, f, f.billingAccount.id, expiry);
        }
        await db`INSERT INTO public.inference_risk_limits
        (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms)
        VALUES ('PLATFORM', '*', 'USD', 'ENFORCE', 80, 40)`;
        const [a, b, c] = await Promise.all([hold(40, ledger), hold(41, ledger), hold(40, ledger)]);
        expect(b.res).toMatchObject(refusal);
        expect([a.res.ok, c.res.ok]).toEqual([true, true]);
        const admitted =
          await db`SELECT wallet_lease_id IS NOT NULL AS wallet, supplier_lease_id IS NOT NULL AS supplier
          FROM public.billing_holds WHERE request_id IN (${a.requestId}::uuid, ${c.requestId}::uuid)`;
        expect(admitted).toEqual(Array(2).fill({ wallet: leases, supplier: leases }));
        expect((await ledger.auditConservation()).ok).toBe(true);
        expect(
          await db`SELECT request_id FROM public.billing_holds WHERE request_id = ${b.requestId}::uuid`,
        ).toHaveLength(0);
        for (const item of [a, c]) await ledger.releaseHold(item.requestId);
        expect((await hold(40, ledger)).res.ok).toBe(true);
      } finally {
        await ledger.drain();
      }
    }),
);

test("symptom: a route switch ignores the prior unknown attempt or charges a rejected rebind", () =>
  withLedgerDb(async (db) => {
    const { f, hold } = await funded(db);
    await db`INSERT INTO public.inference_risk_limits
      (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms)
      VALUES ('PLATFORM', '*', 'USD', 'ENFORCE', 200, 100)`;
    const first = await hold(60);
    expect(first.res.ok).toBe(true);
    const change = (atoms: number) =>
      f.ledger.switchSupplierAttempt({
        request_id: first.requestId,
        failed_attempt_id: first.attemptId,
        failed_outcome: "UNKNOWN",
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: String(atoms),
      });
    expect(await change(41)).toMatchObject(refusal);
    expect(await change(40)).toMatchObject({ ok: true });
  }));

test("property: two independent wallets and suppliers competing for the last platform allowance cannot both enter", () =>
  withLedgerDb(async (db) => {
    const { f, hold, expiry } = await funded(db);
    const other = await f.catalog.upsertBillingAccount({
      name: "other",
      currency: "PTS",
      rpm: 1000,
      tpm: 100000,
      concurrency: 100,
    });
    await f.ledger.creditWallet({
      billing_account_id: other.id,
      currency: "PTS",
      external_ref: "other",
      amount_atoms: "1000",
      kind: "CASH",
    });
    const peer = createLedgerEngine(db, { enableLeases: false });
    const request = () =>
      acquireChatHold(peer, f, other.id, expiry, {
        supplier_account_id: f.accountB.id,
        supplier_channel_id: f.channelB.id,
      });
    let pending: ReturnType<typeof request>[] = [];
    try {
      await db`INSERT INTO public.inference_risk_limits
        (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms)
        VALUES ('PLATFORM', '*', 'USD', 'ENFORCE', 100, 100)`;
      await db.begin(async (tx) => {
        const [blocker] =
          await tx`SELECT pg_backend_pid() AS pid FROM public.inference_risk_limits FOR UPDATE`;
        pending = [hold(100), request()];
        const until = performance.now() + 2000;
        let waiting = 0;
        while (waiting < 2 && performance.now() < until) {
          const [row] = await db`
            WITH RECURSIVE blocked(pid) AS (
              SELECT ${blocker!.pid}::int
              UNION
              SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
              WHERE a.datname = current_database()
            ) SELECT count(*)::int - 1 AS waiting FROM blocked`;
          waiting = row!.waiting;
          if (waiting < 2) await Bun.sleep(5);
        }
        expect(waiting).toBe(2);
      });
      const outcomes = await Promise.all(pending);
      const accepted = outcomes.filter(({ res }) => res.ok);
      expect(accepted).toHaveLength(1);
      expect(outcomes.find(({ res }) => !res.ok)?.res).toMatchObject(refusal);
      await f.ledger.releaseHold(accepted[0]!.requestId);
      expect((await request()).res.ok).toBe(true);
    } finally {
      await Promise.allSettled(pending);
      await peer.drain();
    }
  }));

test("symptom: reviewing an overrun for a higher cost lets a second supplier spend the adjustment again", () =>
  withLedgerDb(async (db) => {
    const { f, hold, expiry } = await funded(db);
    await db`INSERT INTO public.inference_risk_limits
      (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms)
      VALUES ('PLATFORM', '*', 'USD', 'ENFORCE', 100, 100)`;
    const first = await hold(10);
    expect(first.res.ok).toBe(true);
    const commit = makeChatCommit(f, first.requestId, first.attemptId, f.billingAccount.id);
    expect(await f.ledger.commitTerminal(commit)).toMatchObject({
      ok: true,
      supplier_cost_atoms: "50",
    });
    const review = () =>
      f.ledger.resolveSupplierAttempt({
        request_id: first.requestId,
        attempt_id: first.attemptId,
        action: "CONFIRM_OVERRUN",
        supplier_cost_atoms: "70",
        evidence_ref: "confirmed",
        reason: "Supplier statement",
        actor: "finance",
        auto_adjust: true,
      });
    const other = (atoms: number) =>
      acquireChatHold(f.ledger, f, f.billingAccount.id, expiry, {
        supplier_account_id: f.accountB.id,
        supplier_channel_id: f.channelB.id,
        supplier_atoms: String(atoms),
      });
    await f.ledger.adjustSupplierBalance({
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: `supplier-overrun:${first.requestId}:${first.attemptId}`,
      delta_atoms: "-12",
      reason: "First adjustment",
    });
    expect((await other(39)).res).toMatchObject(refusal);
    expect(await review()).toMatchObject({ ok: true, replayed: false });
    expect(await review()).toMatchObject({ ok: true, replayed: true });
    expect((await other(31)).res).toMatchObject(refusal);
    expect((await other(30)).res.ok).toBe(true);
  }));

test("symptom: leased settlement drops the billing account cost when multiple charges share one supplier journal", () =>
  withLedgerDb(async (db) => {
    const { f, hold, expiry } = await funded(db);
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: "batch",
      amount_atoms: "500000000",
    });
    await warmChatLeases(f.ledger, f, f.billingAccount.id, expiry);
    const items = await Promise.all(Array.from({ length: 5 }, () => hold(100)));
    expect(items.every(({ res }) => res.ok)).toBe(true);
    const settled = await Promise.all(
      items.map(({ requestId, attemptId }) =>
        f.ledger.commitTerminal(makeChatCommit(f, requestId, attemptId, f.billingAccount.id)),
      ),
    );
    expect(settled.every((s) => s.ok && s.supplier_cost_atoms === "50")).toBe(true);
    const journals = await db`SELECT e.journal_id FROM public.ledger_entries e
      JOIN public.billing_charges c ON c.supplier_journal_id=e.journal_id
      WHERE e.request_id IS NULL AND e.account='upstream:expense' GROUP BY e.journal_id HAVING count(*)>1`;
    expect(journals.length).toBeGreaterThan(0);
    const allocation = await db`SELECT request_id, atoms::text, basis, billing_account_id
      FROM public.inference_risk_exposure WHERE currency='USD' ORDER BY request_id`;
    expect(allocation).toEqual(
      items
        .map(({ requestId }) => requestId)
        .sort()
        .map((request_id) => ({
          request_id,
          atoms: "50",
          basis: "SUPPLIER_COST",
          billing_account_id: f.billingAccount.id,
        })),
    );
    await db`INSERT INTO public.inference_risk_limits
      (scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
      VALUES ('BILLING_ACCOUNT',${f.billingAccount.id},'USD','ENFORCE',300,300)`;
    expect((await hold(51)).res).toMatchObject(refusal);
    expect((await hold(50)).res.ok).toBe(true);
  }));

test("symptom: first policy activation skips uncommitted hold writers", () =>
  withLedgerDb(async (db) => {
    const { hold } = await funded(db);
    const first = await hold(100);
    expect(first.res.ok).toBe(true);
    const activate = () =>
      db.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '150ms'`;
        await tx`INSERT INTO public.inference_risk_limits
        (scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
        VALUES ('PLATFORM','*','USD','ENFORCE',100,100)`;
      });
    await db.begin(async (writer) => {
      await writer`UPDATE public.billing_holds SET expires_at = expires_at WHERE request_id=${first.requestId}::uuid`;
      await expect(activate()).rejects.toMatchObject({ errno: "55P03" });
    });
    await activate();
    expect((await hold(1)).res).toMatchObject(refusal);
  }));

test("property: a new cost period restores only booked capacity and keeps unresolved exposure across currencies", () =>
  withLedgerDb(async (db) => {
    const { f, hold } = await funded(db);
    const settled = await hold(100);
    expect(settled.res.ok).toBe(true);
    expect(
      await f.ledger.commitTerminal(
        makeChatCommit(f, settled.requestId, settled.attemptId, f.billingAccount.id),
      ),
    ).toMatchObject({ ok: true, supplier_cost_atoms: "50" });
    const pending = await hold(30);
    expect(pending.res.ok).toBe(true);
    expect(await f.ledger.markUnknown(pending.requestId)).toBe(true);
    await db`INSERT INTO public.inference_risk_limits
      (scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
      VALUES ('PLATFORM','*','EUR','ENFORCE',80,80)`;
    expect((await hold(1)).res).toMatchObject(refusal);
    await db`INSERT INTO public.inference_risk_limits
      (scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
      VALUES ('PLATFORM','*','USD','ENFORCE',80,80)`;
    expect((await hold(1)).res).toMatchObject(refusal);
    await db`UPDATE public.inference_risk_limits SET cost_since = statement_timestamp() WHERE currency='USD'`;
    expect((await hold(51)).res).toMatchObject(refusal);
    expect((await hold(50)).res.ok).toBe(true);
  }));
