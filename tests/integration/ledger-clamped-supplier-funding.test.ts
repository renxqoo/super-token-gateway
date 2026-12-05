import { expect, test } from "bun:test";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([
  { budget: 19, supplierRate: 2, customerRate: 1, expected: 19 },
  { budget: 24, supplierRate: 3, customerRate: 2, expected: 12 },
  { budget: 41, supplierRate: 1, customerRate: 3, expected: 13 },
])(
  "symptom: a full-size supplier quote blocks an affordable two-sided hold for $budget customer atoms",
  ({ budget, supplierRate, customerRate, expected }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "clamped-pair",
        amount_atoms: String(budget),
      });
      await f.ledger.rechargeSupplier({
        account_id: f.accountA.id,
        currency: "CNY",
        external_ref: "clamped-pair",
        amount_atoms: "1024",
      });
      const [cell] = await db<{ capacity: string }[]>`
        SELECT max(balance_atoms - reserved_atoms)::text AS capacity
        FROM public.supplier_cells WHERE account_id = ${f.accountA.id} AND currency = 'CNY'
      `;
      const full = 200;
      expect(Number(cell?.capacity)).toBeGreaterThanOrEqual(expected * supplierRate);
      expect(Number(cell?.capacity)).toBeLessThan(full * supplierRate);
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      const input = {
        request_id: requestId,
        attempt_id: attemptId,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat" as const,
        model: "gpt-4o",
        customer_atoms: String(full * customerRate),
        supplier_atoms: String(full * supplierRate),
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "CNY",
        idempotency_key: crypto.randomUUID(),
        fingerprint: requestId,
        expires_at: new Date(Date.now() + 30_000).toISOString(),
      };
      const hold = await f.ledger.acquireHold({
        ...input,
        clamp_to_budget(max) {
          const bound = Number(max / BigInt(customerRate));
          return {
            clamped: true,
            output_bound: bound,
            customer_atoms: String(bound * customerRate),
            supplier_atoms: String(bound * supplierRate),
          };
        },
      });
      expect(hold).toMatchObject({
        ok: true,
        replayed: false,
        held_atoms: String(expected * customerRate),
        effective_output_bound: expected,
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "CNY")).toMatchObject({
        reserved_atoms: String(expected * supplierRate),
        spent_atoms: "0",
      });
      const replay = await f.ledger.acquireHold({ ...input, request_id: crypto.randomUUID() });
      expect(replay).toMatchObject({ ok: true, replayed: true, request_id: requestId });
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: String(budget),
        reserved_atoms: "0",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "CNY")).toMatchObject({
        reserved_atoms: "0",
        spent_atoms: "0",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);
