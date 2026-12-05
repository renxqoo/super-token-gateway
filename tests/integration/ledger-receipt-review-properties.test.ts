import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test("symptom: replay with added usage reopens a dismissed supplier receipt", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const worker = createLedgerEngine(db, { enableLeases: false });
    try {
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "receipt-review-replay-funding",
        amount_atoms: "1000",
        kind: "CASH",
      });
      for (const [action, cost, input, output] of [
        ["DISMISS", "0", "5", "2"],
        ["DISMISS", "17", "20", "3"],
        ["RESUME", "19", "30", "9"],
      ] as const) {
        const request = crypto.randomUUID();
        const attempt = crypto.randomUUID();
        const providerRequest = `provider-${attempt}`;
        const before = await f.ledger.getWallet(f.billingAccount.id, "PTS");
        const supplierBefore = await f.ledger.getSupplierBalance(f.accountA.id, "USD");
        expect(
          await f.ledger.acquireHold({
            request_id: request,
            attempt_id: attempt,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: request,
            customer_atoms: "100",
            supplier_channel_id: f.channelA.id,
            supplier_account_id: f.accountA.id,
            supplier_currency: "USD",
            supplier_atoms: "40",
            customer_price_version_id: f.flatBillingPrice.id,
            supplier_cost_version_id: f.costPrice.id,
            expires_at: new Date(Date.now() + 60000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        expect(await f.ledger.markUnknown(request, new Map([[attempt, providerRequest]]))).toBe(
          true,
        );
        const receipt = {
          request_id: request,
          attempt_id: attempt,
          provider_request_id: providerRequest,
          account_id: f.accountA.id,
          channel_id: f.channelA.id,
          currency: "USD",
          evidence_ref: `evidence-${attempt}`,
          verdict: "FINAL" as const,
          supplier_cost_atoms: cost,
          actor: "supplier-finance",
        };
        expect(await f.ledger.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        expect(
          await worker.submitReconciliationReceipt({
            ...receipt,
            supplier_cost_atoms: String(BigInt(cost) + 1n),
          }),
        ).toEqual({ status: "receipt_conflict" });
        expect(await worker.processReconciliation(1)).toEqual({ receipts: 0, waivers: 0 });
        const review = {
          attempt_id: attempt,
          action,
          review_evidence_ref: `review-${attempt}`,
          reason: "supplier amount reviewed",
          actor: "reviewer",
        };
        const approved = {
          ...receipt,
          actor: "customer-finance",
          customer_usage: { input_tokens: input, output_tokens: output },
        };
        expect(await f.ledger.reviewReconciliationReceipt(review)).toMatchObject({
          state: action === "DISMISS" ? "DISMISSED" : "PENDING",
        });
        const retries = await Promise.all([
          f.ledger.submitReconciliationReceipt(approved),
          worker.submitReconciliationReceipt(approved),
        ]);
        if (action === "DISMISS") {
          expect(retries).toEqual([{ status: "receipt_conflict" }, { status: "receipt_conflict" }]);
          expect(await worker.submitReconciliationReceipt(receipt)).toEqual({
            status: "replayed",
            state: "DISMISSED",
          });
          expect(await worker.processReconciliation(10)).toEqual({ receipts: 0, waivers: 0 });
          await expect(
            f.ledger.resolveRequest({
              request_id: request,
              action: "RELEASE",
              reason: "rejected evidence, no execution",
              actor: "reviewer",
            }),
          ).resolves.toMatchObject({ state: "RELEASED", replayed: false });
        } else {
          expect(retries.map(({ status }) => status).sort()).toEqual(["accepted", "replayed"]);
          const processed = await Promise.all([
            worker.processReconciliation(10),
            f.ledger.processReconciliation(1),
          ]);
          expect(processed.map(({ receipts }) => receipts).sort()).toEqual([0, 1]);
          expect(await worker.submitReconciliationReceipt(approved)).toEqual({
            status: "replayed",
            state: "APPLIED",
          });
        }
        const [row] = await db`SELECT state, customer_usage, review_history,
          (SELECT count(*)::int FROM public.billing_charges WHERE request_id=${request}) AS charges,
          (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${request} AND kind='billing.settled') AS events
          FROM public.billing_reconciliation_receipts WHERE attempt_id=${attempt}`;
        const posted = action === "RESUME" ? 1 : 0;
        expect(row).toMatchObject({
          state: posted ? "APPLIED" : "DISMISSED",
          charges: posted,
          events: posted,
          customer_usage: posted ? approved.customer_usage : null,
        });
        expect(row.review_history).toHaveLength(1);
        expect(row.review_history[0]).toMatchObject({
          action,
          reference: review.review_evidence_ref,
          previous_result: "conflicting_receipt",
        });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
          reserved_atoms: before!.reserved_atoms,
          spent_atoms: String(
            BigInt(before!.spent_atoms) + BigInt(posted) * (BigInt(input) + BigInt(output)),
          ),
        });
        expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
          reserved_atoms: supplierBefore.reserved_atoms,
          spent_atoms: String(BigInt(supplierBefore.spent_atoms) + BigInt(posted) * BigInt(cost)),
        });
      }
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    } finally {
      await worker.drain();
    }
  }));
