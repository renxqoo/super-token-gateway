import { expect, test } from "bun:test";
import {
  createDatabase,
  createLedgerEngine,
  createLedgerQueries,
  type CommitTerminalInput,
} from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

function withSwitchedRequest(
  takeover: "timeout" | "unknown",
  run: (fixture: Awaited<ReturnType<typeof prepareSwitchedRequest>>) => Promise<void>,
) {
  return withLedgerDb(async (db, url) => {
    const takeoverDb = createDatabase(url, 4);
    const worker = createLedgerEngine(takeoverDb, { enableLeases: false });
    try {
      await run(await prepareSwitchedRequest(db, worker, takeover));
    } finally {
      await worker.drain();
      await takeoverDb.close();
    }
  });
}

async function prepareSwitchedRequest(
  db: ReturnType<typeof createDatabase>,
  worker: ReturnType<typeof createLedgerEngine>,
  takeover: "timeout" | "unknown",
) {
  const f = await seedFixture(db);
  const owner = f.ledger;
  const request_id = crypto.randomUUID();
  const firstAttempt = crypto.randomUUID();
  const lastAttempt = crypto.randomUUID();
  const firstProvider = "first-" + firstAttempt;
  const lastProvider = "last-" + lastAttempt;
  await owner.creditWallet({
    billing_account_id: f.billingAccount.id,
    currency: "PTS",
    kind: "CASH",
    external_ref: request_id,
    amount_atoms: "1000",
  });
  expect(
    await owner.acquireHold({
      request_id,
      attempt_id: firstAttempt,
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: request_id,
      customer_atoms: "100",
      supplier_channel_id: f.channelA.id,
      supplier_account_id: f.accountA.id,
      supplier_currency: "USD",
      supplier_atoms: "40",
      supplier_cost_version_id: f.costPrice.id,
      customer_price_version_id: f.flatBillingPrice.id,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }),
  ).toMatchObject({ ok: true });
  expect(
    await owner.switchSupplierAttempt({
      request_id,
      failed_attempt_id: firstAttempt,
      failed_outcome: "UNKNOWN",
      failed_provider_request_id: firstProvider,
      next_attempt_id: lastAttempt,
      next_account_id: f.accountB.id,
      next_channel_id: f.channelB.id,
      next_currency: "USD",
      next_supplier_atoms: "40",
      next_customer_price_version_id: f.flatBillingPrice.id,
      next_customer_price_adjustment: {
        override_id: null,
        discount_numerator: null,
        discount_denominator: null,
      },
      next_supplier_cost_version_id: f.costPrice.id,
    }),
  ).toMatchObject({ ok: true });

  await owner.rememberProviderRequestId(request_id, lastAttempt, lastProvider);

  const wallet = () => worker.getWallet(f.billingAccount.id, "PTS");
  const firstBalance = () => worker.getSupplierBalance(f.accountA.id, "USD");
  const lastBalance = () => worker.getSupplierBalance(f.accountB.id, "USD");
  const getBilling = () => createLedgerQueries(db).getRequestBilling(request_id);
  const firstReceipt = {
    request_id,
    attempt_id: firstAttempt,
    account_id: f.accountA.id,
    channel_id: f.channelA.id,
    currency: "USD",
    provider_request_id: firstProvider,
    evidence_ref: "invoice-" + firstAttempt,
    actor: "finance",
  };
  const lastReceipt = {
    ...firstReceipt,
    attempt_id: lastAttempt,
    account_id: f.accountB.id,
    channel_id: f.channelB.id,
    provider_request_id: lastProvider,
    evidence_ref: "invoice-" + lastAttempt,
  };
  const terminal: CommitTerminalInput = {
    request_id,
    selected_attempt_id: lastAttempt,
    channel_id: f.channelB.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: "21", output_tokens: "8" },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
  };
  const stale: CommitTerminalInput = {
    ...terminal,
    selected_attempt_id: firstAttempt,
    channel_id: f.channelA.id,
    usage: { input_tokens: "16", output_tokens: "10" },
  };
  if (takeover === "timeout") {
    await db`UPDATE public.billing_holds SET expires_at=now()-interval '1 second' WHERE request_id=${request_id}`;
    expect(await worker.sweepTimedOutHolds(1)).toBe(1);
  } else {
    expect(await worker.markUnknown(request_id)).toBe(true);
  }
  return {
    db,
    request_id,
    lastAttempt,
    owner,
    worker,
    wallet,
    firstBalance,
    lastBalance,
    getBilling,
    firstReceipt,
    lastReceipt,
    terminal,
    stale,
  };
}

test.each(["timeout", "unknown"] as const)(
  "symptom: an old attempt steals customer settlement and loses the final supplier cost after %s takeover",
  (takeover) =>
    withSwitchedRequest(
      takeover,
      async ({
        db,
        request_id,
        lastAttempt,
        owner,
        worker,
        wallet,
        firstBalance,
        lastBalance,
        getBilling,
        firstReceipt,
        terminal,
        stale,
      }) => {
        expect(await worker.commitTerminal(stale)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
        expect((await getBilling()).charge).toBeNull();
        expect(await lastBalance()).toMatchObject({ reserved_atoms: "40", spent_atoms: "0" });

        const receipt = {
          ...firstReceipt,
          verdict: "FINAL" as const,
          supplier_cost_atoms: "13",
          customer_usage: stale.usage,
        };
        expect(await worker.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        expect(await worker.processReconciliation(5)).toEqual({ receipts: 1, waivers: 0 });
        expect(await firstBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "13" });
        expect(await wallet()).toMatchObject({ reserved_atoms: "100", spent_atoms: "0" });

        const resolution = {
          request_id,
          attempt_id: lastAttempt,
          evidence_ref: "verified-" + lastAttempt,
          reason: "Final distributor invoice",
          actor: "finance",
          action: "SETTLE" as const,
          supplier_cost_atoms: "25",
        };
        expect(await worker.resolveSupplierAttempt(resolution)).toEqual({
          ok: true,
          replayed: false,
          state: "SETTLED",
        });
        const outcomes = await Promise.all([
          owner.commitTerminal(terminal),
          worker.commitTerminal(terminal),
          owner.commitTerminal(terminal),
        ]);
        for (const result of outcomes)
          expect(result).toMatchObject({
            ok: true,
            customer_atoms: "29",
            supplier_cost_atoms: "25",
            outcome: "UNKNOWN_RESOLVED",
          });
        expect(outcomes.filter((result) => result.ok && !result.replayed)).toHaveLength(1);
        expect(await owner.commitTerminal(stale)).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
        expect(
          await owner.commitTerminal({ ...terminal, channel_id: stale.channel_id }),
        ).toMatchObject({
          ok: false,
          code: "invalid_state",
        });
        expect(
          await worker.commitTerminal({
            ...terminal,
            supplier_currency: "EUR",
            supplier_pricing: { ...terminal.supplier_pricing, currency: "EUR" },
          }),
        ).toMatchObject({ ok: false, code: "invalid_state" });
        expect(await worker.resolveSupplierAttempt(resolution)).toEqual({
          ok: true,
          replayed: true,
          state: "SETTLED",
        });
        expect(await owner.submitReconciliationReceipt(receipt)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
        expect(await firstBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "13" });
        expect(await lastBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "25" });
        expect(await wallet()).toMatchObject({
          available_atoms: "971",
          reserved_atoms: "0",
          spent_atoms: "29",
        });
        const [counts] = await db`SELECT
      (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${request_id} AND kind='billing.settled') AS events,
      (SELECT count(*)::int FROM public.ledger_entries WHERE request_id=${request_id} AND side='SUPPLIER' AND ordinal=0) AS supplier_journals`;
        expect(counts).toEqual({ events: 1, supplier_journals: 2 });
        expect((await getBilling()).charge).toMatchObject({
          selectedAttemptId: lastAttempt,
          customerAtoms: "29",
          supplierCostAtoms: "25",
        });
        expect(await worker.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      },
    ),
);

test.each(["timeout", "unknown"] as const)(
  "symptom: a closed NOT_EXECUTED receipt prevents release of customer funds after %s takeover",
  (takeover) =>
    withSwitchedRequest(
      takeover,
      async ({
        request_id,
        lastAttempt,
        owner,
        worker,
        wallet,
        firstBalance,
        lastBalance,
        getBilling,
        firstReceipt,
      }) => {
        const receipt = { ...firstReceipt, verdict: "NOT_EXECUTED" as const };
        const resolution = {
          request_id,
          attempt_id: lastAttempt,
          evidence_ref: "no-execution-" + lastAttempt,
          reason: "Verified that the final attempt did not execute",
          actor: "finance",
          action: "RELEASE" as const,
        };
        expect(await worker.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        const release = {
          request_id,
          reason: resolution.reason,
          actor: resolution.actor,
          action: resolution.action,
        };
        await expect(owner.resolveRequest(release)).rejects.toThrow(
          "Request already has a reconciliation receipt",
        );
        expect(await wallet()).toMatchObject({ reserved_atoms: "100", spent_atoms: "0" });
        expect(await worker.processReconciliation(5)).toEqual({ receipts: 1, waivers: 0 });
        expect(await worker.resolveSupplierAttempt(resolution)).toEqual({
          ok: true,
          replayed: false,
          state: "RELEASED",
        });

        const outcomes = await Promise.all([
          owner.resolveRequest(release),
          worker.resolveRequest(release),
        ]);
        expect(outcomes.map(({ replayed }) => replayed).sort()).toEqual([false, true]);
        expect(outcomes.map(({ state }) => state)).toEqual(["RELEASED", "RELEASED"]);
        expect(await owner.submitReconciliationReceipt(receipt)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
        expect(await firstBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "0" });
        expect(await lastBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "0" });
        expect(await wallet()).toMatchObject({
          available_atoms: "1000",
          reserved_atoms: "0",
          spent_atoms: "0",
        });
        expect((await getBilling()).charge).toBeNull();
        expect(await worker.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      },
    ),
);

const supplierFinalizations = [
  { firstCost: "13", lastCost: "25" },
  { firstCost: "0", lastCost: "25" },
  { firstCost: "13", lastCost: null },
] as const;

test.each(supplierFinalizations)(
  "symptom: applied supplier receipts ($firstCost, $lastCost) strand customer preauthorization",
  ({ firstCost, lastCost }) =>
    withSwitchedRequest(
      "unknown",
      async ({
        request_id,
        owner,
        worker,
        wallet,
        firstBalance,
        lastBalance,
        getBilling,
        firstReceipt,
        lastReceipt,
      }) => {
        const first = {
          ...firstReceipt,
          verdict: "FINAL" as const,
          supplier_cost_atoms: firstCost,
        };
        const last =
          lastCost === null
            ? { ...lastReceipt, verdict: "NOT_EXECUTED" as const }
            : { ...lastReceipt, verdict: "FINAL" as const, supplier_cost_atoms: lastCost };
        for (const receipt of [first, last]) {
          expect(await worker.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        }
        expect(await worker.processReconciliation(2)).toEqual({ receipts: 2, waivers: 0 });
        expect(await wallet()).toMatchObject({ reserved_atoms: "100", spent_atoms: "0" });
        const supplierBefore = [await firstBalance(), await lastBalance()];
        expect(supplierBefore).toMatchObject([
          { reserved_atoms: "0", spent_atoms: firstCost },
          { reserved_atoms: "0", spent_atoms: lastCost ?? "0" },
        ]);
        const release = {
          request_id,
          action: "RELEASE" as const,
          reason: "Verified delivery failure without a customer charge",
          actor: "finance",
        };
        expect(await owner.resolveRequest(release)).toEqual({ replayed: false, state: "RELEASED" });
        expect(await worker.resolveRequest(release)).toEqual({ replayed: true, state: "RELEASED" });
        expect(await wallet()).toMatchObject({
          available_atoms: "1000",
          reserved_atoms: "0",
          spent_atoms: "0",
        });
        expect((await getBilling()).charge).toBeNull();
        expect([await firstBalance(), await lastBalance()]).toEqual(supplierBefore);
        for (const receipt of [first, last]) {
          expect(await worker.submitReconciliationReceipt(receipt)).toEqual({
            status: "replayed",
            state: "APPLIED",
          });
        }
        expect(await worker.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      },
    ),
);

test("an applied supplier receipt cannot release a sibling with an unknown outcome", () =>
  withSwitchedRequest(
    "unknown",
    async ({ request_id, owner, worker, wallet, lastBalance, firstReceipt }) => {
      expect(
        await worker.submitReconciliationReceipt({
          ...firstReceipt,
          verdict: "FINAL",
          supplier_cost_atoms: "13",
        }),
      ).toEqual({ status: "accepted" });
      expect(await worker.processReconciliation(1)).toEqual({ receipts: 1, waivers: 0 });
      await expect(
        owner.resolveRequest({
          request_id,
          action: "RELEASE",
          reason: "Customer delivery failed",
          actor: "finance",
        }),
      ).rejects.toThrow("Request already has a reconciliation receipt");
      expect(await wallet()).toMatchObject({ reserved_atoms: "100", spent_atoms: "0" });
      expect(await lastBalance()).toMatchObject({ reserved_atoms: "40", spent_atoms: "0" });
    },
  ));

test.each(["PENDING", "REVIEW"] as const)(
  "customer release remains blocked by %s usage evidence after supplier settlement",
  (receiptState) =>
    withSwitchedRequest(
      "unknown",
      async ({ request_id, owner, worker, wallet, firstReceipt, lastReceipt }) => {
        const last = { ...lastReceipt, verdict: "FINAL" as const, supplier_cost_atoms: "25" };
        for (const receipt of [
          { ...firstReceipt, verdict: "FINAL" as const, supplier_cost_atoms: "13" },
          last,
        ]) {
          expect(await worker.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        }
        expect(await worker.processReconciliation(2)).toEqual({ receipts: 2, waivers: 0 });
        const withUsage = { ...last, customer_usage: { input_tokens: "101", output_tokens: "8" } };
        expect(await worker.submitReconciliationReceipt(withUsage)).toEqual({ status: "accepted" });
        if (receiptState === "REVIEW") {
          expect(await worker.processReconciliation(1)).toEqual({ receipts: 1, waivers: 0 });
        }
        expect(await worker.submitReconciliationReceipt(withUsage)).toEqual({
          status: "replayed",
          state: receiptState,
        });
        await expect(
          owner.resolveRequest({
            request_id,
            action: "RELEASE",
            reason: "Customer delivery failed",
            actor: "finance",
          }),
        ).rejects.toThrow("Request already has a reconciliation receipt");
        expect(await wallet()).toMatchObject({ reserved_atoms: "100", spent_atoms: "0" });
      },
    ),
);

test.each(["latest-first", "earlier-first"] as const)(
  "symptom: independently queued supplier receipts strand customer settlement in %s order",
  (order) =>
    withSwitchedRequest(
      "timeout",
      async ({
        db,
        owner,
        worker,
        wallet,
        firstBalance,
        lastBalance,
        getBilling,
        firstReceipt,
        lastReceipt,
        terminal,
      }) => {
        const earlier = { ...firstReceipt, verdict: "FINAL" as const, supplier_cost_atoms: "13" };
        const latest = {
          ...lastReceipt,
          verdict: "FINAL" as const,
          supplier_cost_atoms: "25",
          customer_usage: terminal.usage,
        };
        const receipts = order === "latest-first" ? [latest, earlier] : [earlier, latest];
        for (const receipt of receipts)
          expect(await owner.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        const queued = await db<
          { attempt_id: string }[]
        >`SELECT attempt_id FROM public.billing_reconciliation_receipts
      WHERE request_id=${terminal.request_id} ORDER BY created_at, attempt_id`;
        expect(queued.map(({ attempt_id }) => attempt_id)).toEqual(
          receipts.map(({ attempt_id }) => attempt_id),
        );
        expect(await worker.processReconciliation(2)).toEqual({ receipts: 2, waivers: 0 });

        expect(await owner.submitReconciliationReceipt(earlier)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
        expect(await owner.submitReconciliationReceipt(latest)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
        expect((await getBilling()).charge).toMatchObject({
          selectedAttemptId: latest.attempt_id,
          customerAtoms: "29",
          supplierCostAtoms: "25",
        });
        expect(await firstBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "13" });
        expect(await lastBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "25" });
        expect(await wallet()).toMatchObject({
          available_atoms: "971",
          reserved_atoms: "0",
          spent_atoms: "29",
        });
      },
    ),
);
