import { expect, test } from "bun:test";
import { createLedgerEngine, type CommitTerminalInput } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each(["receipt", "manual"] as const)(
  "symptom: late terminal replay omits the customer charge after takeover and %s supplier settlement",
  (source) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const owner = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, leaseTtlMs: 60_000 });
      const worker = createLedgerEngine(db, { enableLeases: false });
      const restarted = createLedgerEngine(db, { enableLeases: false });
      try {
        await f.ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          kind: "CASH",
          external_ref: "terminal-replay-takeover",
          amount_atoms: "100000000",
        });
        async function acquire() {
          const request_id = crypto.randomUUID();
          const attempt_id = crypto.randomUUID();
          expect(
            await owner.acquireHold({
              request_id,
              attempt_id,
              billing_account_id: f.billingAccount.id,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: request_id,
              customer_atoms: "200",
              supplier_account_id: f.accountA.id,
              supplier_channel_id: f.channelA.id,
              supplier_currency: "USD",
              supplier_cost_version_id: f.costPrice.id,
              customer_price_version_id: f.flatBillingPrice.id,
              supplier_atoms: "100",
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            }),
          ).toMatchObject({ ok: true });
          return { request_id, attempt_id };
        }

        const warm = await Promise.all(Array.from({ length: 16 }, acquire));
        await Promise.all(warm.map(({ request_id }) => owner.releaseHold(request_id)));
        const { request_id, attempt_id } = await acquire();
        const [leased] = await db`
          SELECT wallet_lease_id, supplier_lease_id
          FROM public.billing_holds WHERE request_id = ${request_id}
        `;
        expect(leased).toMatchObject({
          wallet_lease_id: expect.any(String),
          supplier_lease_id: expect.any(String),
        });
        const providerRequestId = crypto.randomUUID();
        const evidenceRef = `confirmed-cost:${providerRequestId}`;
        await owner.rememberProviderRequestId(request_id, attempt_id, providerRequestId);
        await db`UPDATE public.wallet_leases SET expires_at = now() - interval '1 second'
          WHERE id = ${leased!.wallet_lease_id}`;
        await db`UPDATE public.supplier_leases SET expires_at = now() - interval '1 second'
          WHERE id = ${leased!.supplier_lease_id}`;
        expect(await worker.sweepExpiredLeases()).toBe(2);
        await db`UPDATE public.billing_holds SET expires_at = now() - interval '1 second'
          WHERE request_id = ${request_id}`;
        expect(await worker.sweepTimedOutHolds()).toBe(1);
        if (source === "receipt") {
          expect(
            await worker.submitReconciliationReceipt({
              request_id,
              attempt_id,
              account_id: f.accountA.id,
              channel_id: f.channelA.id,
              currency: "USD",
              provider_request_id: providerRequestId,
              evidence_ref: evidenceRef,
              actor: "worker",
              verdict: "FINAL",
              supplier_cost_atoms: "50",
            }),
          ).toEqual({ status: "accepted" });
          expect(await worker.processReconciliation(10)).toEqual({ receipts: 1, waivers: 0 });
        } else {
          expect(
            await worker.markUnknown(request_id, new Map([[attempt_id, providerRequestId]])),
          ).toBe(true);
          expect(
            await worker.resolveSupplierAttempt({
              request_id,
              attempt_id,
              evidence_ref: evidenceRef,
              actor: "fixture",
              reason: "confirmed supplier execution",
              action: "SETTLE",
              supplier_cost_atoms: "50",
            }),
          ).toMatchObject({ ok: true, replayed: false });
        }

        const customerWallet = () => worker.getWallet(f.billingAccount.id, "PTS");
        const supplierBalance = () => worker.getSupplierBalance(f.accountA.id, "USD");
        const supplierDebit = () => db`
          SELECT journal_id, atoms::text FROM public.ledger_entries
          WHERE request_id = ${request_id} AND side = 'SUPPLIER' AND account = 'upstream:expense'
        `;
        const [initialDebit] = await supplierDebit();
        expect(initialDebit).toMatchObject({ journal_id: expect.any(String), atoms: "50" });
        expect(await customerWallet()).toMatchObject({ reserved_atoms: "200", spent_atoms: "0" });
        expect(await supplierBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "50" });

        const terminal: CommitTerminalInput = {
          request_id,
          selected_attempt_id: attempt_id,
          channel_id: f.channelA.id,
          billing_price_id: f.flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
          billing_basis: "PROVIDER_USAGE",
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
          usage: { input_tokens: "60", output_tokens: "40" },
        };
        const committed = await owner.commitTerminal(terminal);
        expect(committed).toMatchObject({
          ok: true,
          replayed: false,
          outcome: "UNKNOWN_RESOLVED",
          customer_atoms: "100",
          supplier_cost_atoms: "50",
        });
        if (!committed.ok) throw new Error(committed.message);
        const duplicates = await Promise.all([
          restarted.commitTerminal(terminal),
          worker.commitTerminal(terminal),
        ]);
        for (const duplicate of duplicates)
          expect(duplicate).toEqual({ ...committed, replayed: true });

        expect(await customerWallet()).toMatchObject({
          available_atoms: "99999900",
          reserved_atoms: "0",
          spent_atoms: "100",
        });
        expect(await supplierBalance()).toMatchObject({ reserved_atoms: "0", spent_atoms: "50" });
        expect(await supplierDebit()).toEqual([initialDebit]);
        expect(
          await db`
          SELECT selected_attempt_id, supplier_journal_id FROM public.billing_charges
          WHERE request_id = ${request_id}
        `,
        ).toEqual([
          { selected_attempt_id: attempt_id, supplier_journal_id: initialDebit!.journal_id },
        ]);
        expect(
          await db`
          SELECT payload->>'charge_id' AS charge_id FROM public.outbox_events
          WHERE request_id = ${request_id} AND kind = 'billing.settled'
        `,
        ).toEqual([{ charge_id: committed.charge_id }]);
        expect(await worker.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      } finally {
        await owner.drain();
        await worker.drain();
        await restarted.drain();
      }
    }),
);
