import { expect, test } from "bun:test";
import type { PricingSnapshot, RateCard } from "@gateway/kernel";
import type { SupplierHoldEntry } from "@gateway/ledger";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";

function snapshot(card: RateCard): PricingSnapshot {
  return {
    version: 1,
    rated_at: "2026-01-01T00:00:00.000Z",
    side: card.side,
    currency: card.currency,
    base_currency: card.currency,
    rate_card_id: card.id,
    basis: card.basis,
    effective_card: card,
    matched_matrix_index: null,
    applied_modifiers: [],
    fx_version_id: null,
    fx_rate: null,
    combined_multiplier: { numerator: "1", denominator: "1" },
  };
}

test.each([
  ["queued rebound", "FAILED", false, true],
  ["single rebound", "FAILED", true, true],
  ["queued ambiguous", "UNKNOWN", false, false],
  ["single new cell", "FAILED", true, false],
] as const)(
  "property: %s preserves fallback price evidence and supplier allocation",
  (_, failedOutcome, single, rebound) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "fallback-evidence",
        amount_atoms: "500",
        kind: "CASH",
      });
      const customer = snapshot({
        id: f.billingPrice.id,
        side: "CUSTOMER",
        currency: "PTS",
        basis: "PROVIDER_USAGE",
        rates: f.billingPrice.rates,
        ceilings: { input_tokens: "100" },
      });
      const supplier = snapshot({
        id: f.costPrice.id,
        side: "SUPPLIER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: f.costPrice.rates,
        ceilings: { input_tokens: "100" },
      });
      const adjustment = { override_id: null, discount_numerator: "3", discount_denominator: "4" };
      const target = rebound ? f.channelA : f.channelB;

      for (const withPrice of [false, true]) {
        const requestId = crypto.randomUUID();
        const first = crypto.randomUUID();
        const next = crypto.randomUUID();
        expect(
          await f.ledger.acquireHold({
            request_id: requestId,
            attempt_id: first,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: "supplier-switch-evidence",
            customer_atoms: "100",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "37",
            expires_at: new Date(Date.now() + 30_000).toISOString(),
          }),
        ).toMatchObject({ ok: true, held_atoms: "100" });

        const switched = await f.ledger.switchSupplierAttempt({
          request_id: requestId,
          failed_attempt_id: first,
          failed_outcome: failedOutcome,
          next_attempt_id: next,
          next_account_id: target.account_id,
          next_channel_id: target.id,
          next_currency: "USD",
          next_supplier_atoms: rebound ? "37" : "41",
          ...(single ? { required_customer_atoms: "100" } : {}),
          ...(withPrice
            ? {
                next_supplier_cost_version_id: f.costPrice.id,
                next_customer_price_version_id: f.billingPrice.id,
                next_customer_price_adjustment: adjustment,
                next_customer_pricing_snapshot: customer,
                next_supplier_pricing_snapshot: supplier,
              }
            : { next_customer_price_adjustment: adjustment }),
        });
        expect(switched).toMatchObject({ ok: true, held_atoms: "100" });
        if (!switched.ok) throw new Error(switched.code);

        const [stored] = await db<{ supplier_holds: SupplierHoldEntry[] }[]>`
          SELECT supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}
        `;
        const holds = stored!.supplier_holds;
        expect(holds).toHaveLength(2);
        expect(holds[0]).toMatchObject({
          attempt_id: first,
          state: failedOutcome === "FAILED" ? "RELEASED" : "UNKNOWN",
        });
        if (rebound) expect(holds[0]!.cell).toBe(switched.next_cell);
        expect(holds[1]).toEqual({
          attempt_id: next,
          account_id: target.account_id,
          channel_id: target.id,
          currency: "USD",
          cell: switched.next_cell,
          held_atoms: rebound ? "37" : "41",
          state: "HELD",
          ...(withPrice
            ? {
                cost_version_id: f.costPrice.id,
                customer_price_version_id: f.billingPrice.id,
                customer_price_adjustment: adjustment,
                customer_pricing_snapshot: customer,
                supplier_pricing_snapshot: supplier,
              }
            : {}),
        });
        expect(await f.ledger.releaseHold(requestId)).toBe(true);
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([
  { path: "queued rebound", outcome: "FAILED", single: false, rebound: true },
  { path: "queued ambiguous", outcome: "UNKNOWN", single: false, rebound: false },
  { path: "single", outcome: "FAILED", single: true, rebound: false },
] as const)(
  "symptom: a deadlock rejects a $path supplier switch instead of retrying it",
  ({ outcome, single, rebound }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "deadlock-switch",
        amount_atoms: "500",
        kind: "CASH",
      });
      const requestId = crypto.randomUUID();
      const first = crypto.randomUUID();
      const next = crypto.randomUUID();
      const target = rebound ? f.channelA : f.channelB;
      const nextAtoms = rebound ? "37" : "41";
      expect(
        await f.ledger.acquireHold({
          request_id: requestId,
          attempt_id: first,
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "deadlock-switch",
          customer_atoms: "100",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "37",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ ok: true });

      let switching: Promise<unknown> | undefined;
      await db.begin(async (tx) => {
        await tx`SET LOCAL deadlock_timeout = '10s'`;
        await tx`
          SELECT id FROM public.upstream_accounts WHERE id = ${target.account_id} FOR UPDATE
        `;
        switching = f.ledger
          .switchSupplierAttempt({
            request_id: requestId,
            failed_attempt_id: first,
            failed_outcome: outcome,
            next_attempt_id: next,
            next_account_id: target.account_id,
            next_channel_id: target.id,
            next_currency: "USD",
            next_supplier_atoms: nextAtoms,
            ...(single ? { required_customer_atoms: "100" } : {}),
          })
          .catch((error: unknown) => error);
        const deadline = performance.now() + 900;
        for (;;) {
          const waiting = await db`
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%FROM public.upstream_accounts%'
          `;
          if (waiting.length > 0) break;
          if (performance.now() > deadline) throw new Error("Switch never waited for the account");
          await Bun.sleep(5);
        }
        await tx`
          SELECT request_id FROM public.billing_holds
          WHERE request_id = ${requestId} FOR NO KEY UPDATE
        `;
      });

      expect(await switching).toMatchObject({ ok: true, held_atoms: "100" });
      const [stored] = await db<{ supplier_holds: SupplierHoldEntry[] }[]>`
        SELECT supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}
      `;
      expect(
        stored!.supplier_holds.map((hold) => [hold.attempt_id, hold.state, hold.held_atoms]),
      ).toEqual([
        [first, outcome === "FAILED" ? "RELEASED" : "UNKNOWN", "37"],
        [next, "HELD", nextAtoms],
      ]);
      expect(await f.ledger.getSupplierBalance(target.account_id, "USD")).toMatchObject({
        reserved_atoms: nextAtoms,
      });
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);
