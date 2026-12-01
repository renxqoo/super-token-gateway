import { expect, test } from "bun:test";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";

test.each([
  ["FINAL", "1", 1],
  ["FINAL", "16", 5],
  ["FINAL", "40", 2],
  ["NOT_EXECUTED", "0", 3],
] as const)(
  "a late %s receipt costing %s after a waiver never reopens the customer charge (batch=%i)",
  async (verdict, cost, batch) => {
    await withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "waiver-credit",
        amount_atoms: "500",
        kind: "CASH",
      });
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      const held = await f.ledger.acquireHold({
        request_id: requestId,
        attempt_id: attemptId,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: requestId,
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "40",
        supplier_cost_version_id: f.costPrice.id,
        customer_price_version_id: f.billingPrice.id,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(held.ok).toBe(true);
      await f.ledger.markUnknown(requestId, new Map([[attemptId, "late-vendor-id"]]));
      await db`UPDATE public.billing_holds SET reconciliation_started_at=now()-interval '1 hour' WHERE request_id=${requestId}`;
      expect(await f.ledger.processReconciliation(batch)).toEqual({ receipts: 0, waivers: 0 });
      await f.ledger.putReconciliationBudget("USD", "39");
      const policy = {
        billing_account_id: f.billingAccount.id,
        channel_id: f.channelA.id,
        supplier_currency: "USD",
        enabled: true,
        include_historical: true,
        age_seconds: 1800,
        max_customer_atoms: "100",
        limit_atoms: "40",
      };
      await f.ledger.putReconciliationPolicy(policy);
      expect(await f.ledger.processReconciliation(batch)).toEqual({ receipts: 0, waivers: 0 });
      await f.ledger.putReconciliationBudget("USD", "40");
      expect(await f.ledger.processReconciliation(batch)).toEqual({ receipts: 0, waivers: 1 });
      expect(await f.ledger.putReconciliationBudget("USD", "39")).toBeNull();
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "500",
        reserved_atoms: "0",
        spent_atoms: "0",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        reserved_atoms: "40",
      });
      expect(
        (await f.ledger.listReconciliationCases(10, 0)).map((entry) => entry.request_id),
      ).toEqual([requestId]);

      expect(
        (
          await f.ledger.submitReconciliationReceipt({
            request_id: requestId,
            attempt_id: attemptId,
            account_id: f.accountA.id,
            channel_id: f.channelA.id,
            currency: "USD",
            provider_request_id: "late-vendor-id",
            evidence_ref: "vendor-invoice-row-1",
            actor: "finance-test",
            ...(verdict === "FINAL"
              ? {
                  verdict,
                  supplier_cost_atoms: cost,
                  customer_usage: { input_tokens: "30", output_tokens: "6" },
                }
              : { verdict }),
          })
        ).status,
      ).toBe("accepted");
      expect(await f.ledger.processReconciliation(batch)).toEqual({ receipts: 1, waivers: 0 });
      expect(await f.ledger.processReconciliation(batch)).toEqual({ receipts: 0, waivers: 0 });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "500",
        reserved_atoms: "0",
        spent_atoms: "0",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        reserved_atoms: "0",
        spent_atoms: cost,
      });
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    });
  },
);
