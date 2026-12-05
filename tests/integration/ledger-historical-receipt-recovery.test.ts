import { expect, test } from "bun:test";
import { createDatabase, createLedgerEngine } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const scenarios = [
  { receiptState: "APPLIED", vendorCost: "7", input: "9", output: "4", customerCost: "13" },
  { receiptState: "DISMISSED", vendorCost: "0", input: "21", output: "8", customerCost: "29" },
] as const;

test.each(scenarios)(
  "symptom: a $receiptState FINAL supplier receipt strands historical customer billing after takeover",
  ({ receiptState, vendorCost, input, output, customerCost }) =>
    withLedgerDb(async (db, url) => {
      const f = await seedFixture(db);
      const takeoverDb = createDatabase(url, 4);
      const takeover = createLedgerEngine(takeoverDb, { enableLeases: false });
      try {
        const requestId = crypto.randomUUID();
        const attemptId = crypto.randomUUID();
        const providerId = "historical-" + attemptId;
        const scope = { account_id: f.accountA.id, channel_id: f.channelA.id, currency: "USD" };
        const wallet = () => f.ledger.getWallet(f.billingAccount.id, "PTS");
        const supplier = () => takeover.getSupplierBalance(scope.account_id, scope.currency);
        const supplierBefore = await supplier();
        await f.ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          kind: "CASH",
          external_ref: "historical-receipt-takeover",
          amount_atoms: "1000",
        });
        expect(
          await f.ledger.acquireHold({
            request_id: requestId,
            attempt_id: attemptId,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: requestId,
            customer_atoms: "50",
            supplier_channel_id: scope.channel_id,
            supplier_account_id: scope.account_id,
            supplier_currency: scope.currency,
            supplier_atoms: "30",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        await f.ledger.rememberProviderRequestId(requestId, attemptId, providerId);
        await db`UPDATE public.billing_holds SET expires_at=now()-interval '1 second' WHERE request_id=${requestId}`;
        expect(await takeover.sweepTimedOutHolds(1)).toBe(1);
        const claim = await takeover.claimReconciliationPoll(scope, 60_000);
        expect(claim).toEqual({
          request_id: requestId,
          attempt_id: attemptId,
          provider_request_id: providerId,
        });
        expect(await f.ledger.claimReconciliationPoll(scope, 60_000)).toBeNull();
        const receipt = {
          ...scope,
          request_id: requestId,
          attempt_id: attemptId,
          provider_request_id: providerId,
          evidence_ref: "invoice-" + attemptId,
          actor: "provider-reconciliation-poll",
          verdict: "FINAL" as const,
          supplier_cost_atoms: vendorCost,
        };
        expect(await takeover.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        expect(await takeover.processReconciliation(1)).toEqual({ receipts: 1, waivers: 0 });
        expect(await f.ledger.submitReconciliationReceipt(receipt)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
        expect(await supplier()).toMatchObject({
          reserved_atoms: supplierBefore.reserved_atoms,
          spent_atoms: String(BigInt(supplierBefore.spent_atoms) + BigInt(vendorCost)),
        });

        const settlement = {
          request_id: requestId,
          action: "SETTLE" as const,
          billing_price_id: f.flatBillingPrice.id,
          supplier_cost_version_id: f.costPrice.id,
          supplier_cost_atoms: vendorCost,
          usage: { input_tokens: input, output_tokens: output },
          actor: "finance",
          reason: "Verified usage and historical prices from invoice",
        };
        const getEvidence = async () => {
          const [row] = await db`SELECT state, result FROM public.billing_reconciliation_receipts
            WHERE attempt_id=${attemptId}`;
          return row;
        };
        if (receiptState === "DISMISSED") {
          expect(
            await f.ledger.submitReconciliationReceipt({
              ...receipt,
              actor: settlement.actor,
              customer_usage: settlement.usage,
            }),
          ).toEqual({ status: "accepted" });
          expect(await takeover.processReconciliation(1)).toEqual({ receipts: 1, waivers: 0 });
          expect(await getEvidence()).toMatchObject({
            state: "REVIEW",
            result: "customer_authorization_unavailable",
          });
          await expect(takeover.resolveRequest(settlement)).rejects.toThrow(
            "Request already has a reconciliation receipt",
          );
          expect(
            await takeover.reviewReconciliationReceipt({
              attempt_id: attemptId,
              action: "DISMISS",
              review_evidence_ref: "customer-usage-review-" + attemptId,
              reason: "Historical price versions require manual settlement",
              actor: "reviewer",
            }),
          ).toMatchObject({ state: "DISMISSED" });
        }
        await expect(
          takeover.resolveRequest({ ...settlement, supplier_cost_atoms: "11" }),
        ).rejects.toThrow();
        expect(await wallet()).toMatchObject({ reserved_atoms: "50", spent_atoms: "0" });
        expect(await supplier()).toMatchObject({
          reserved_atoms: supplierBefore.reserved_atoms,
          spent_atoms: String(BigInt(supplierBefore.spent_atoms) + BigInt(vendorCost)),
        });

        const settled = await Promise.all([
          f.ledger.resolveRequest(settlement),
          takeover.resolveRequest(settlement),
        ]);
        expect(settled.map(({ replayed }) => replayed).sort()).toEqual([false, true]);
        expect(settled.map(({ state }) => state)).toEqual(["UNKNOWN_RESOLVED", "UNKNOWN_RESOLVED"]);
        expect(await takeover.resolveRequest(settlement)).toEqual({
          replayed: true,
          state: "UNKNOWN_RESOLVED",
        });
        const [charge] = await db`SELECT selected_attempt_id, customer_atoms::text,
            supplier_cost_atoms::text, supplier_journal_id,
            (SELECT count(*)::int FROM public.billing_resolutions WHERE request_id=${requestId}) AS decisions,
            (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${requestId} AND kind='billing.settled') AS events
          FROM public.billing_charges WHERE request_id=${requestId}`;
        expect(charge).toMatchObject({
          selected_attempt_id: attemptId,
          customer_atoms: customerCost,
          supplier_cost_atoms: vendorCost,
          decisions: 1,
          events: 1,
        });
        const journals = Array.from(
          await db`SELECT journal_id, reference, count(*)::int AS lines FROM public.ledger_entries
            WHERE request_id=${requestId} AND side='SUPPLIER' GROUP BY journal_id, reference`,
        );
        if (vendorCost === "0") {
          expect(charge!.supplier_journal_id).toBeNull();
          expect(journals).toEqual([]);
        } else {
          expect(journals).toEqual([
            {
              journal_id: charge!.supplier_journal_id,
              reference: "supplier_attempt_resolution:" + attemptId,
              lines: 2,
            },
          ]);
        }
        expect(await wallet()).toMatchObject({ reserved_atoms: "0", spent_atoms: customerCost });
        expect(await supplier()).toMatchObject({
          reserved_atoms: supplierBefore.reserved_atoms,
          spent_atoms: String(BigInt(supplierBefore.spent_atoms) + BigInt(vendorCost)),
        });
        expect(await takeover.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      } finally {
        await takeover.drain();
        await takeoverDb.close();
      }
    }),
);
