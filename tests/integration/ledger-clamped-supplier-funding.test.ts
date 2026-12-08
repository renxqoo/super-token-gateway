import { expect, test } from "bun:test";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each(
  [
    { budget: 19, supplierRate: 2, customerRate: 1, expected: 19 },
    { budget: 24, supplierRate: 3, customerRate: 2, expected: 12 },
    { budget: 41, supplierRate: 1, customerRate: 3, expected: 13 },
  ].flatMap((scenario) => [false, true].map((hint) => ({ ...scenario, hint }))),
)(
  "symptom: a full-size supplier quote blocks an affordable hold for $budget customer atoms (cooldown=$hint)",
  ({ budget, supplierRate, customerRate, expected, hint }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "clamped-pair",
        amount_atoms: String(budget),
      });
      const recharge = await f.ledger.rechargeSupplier({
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
        ...(hint && {
          supplier_funding_hint: {
            revision: recharge.funding_revision!,
            rejected_atoms: input.supplier_atoms,
            expires_at_epoch_ms: Date.now() + 30_000,
          },
        }),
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

test("symptom: a contended retry searches for nominal supplier atoms after the wallet clamps the quote", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      kind: "CASH",
      external_ref: "contended-wallet",
      amount_atoms: "1",
    });
    const credit = await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "CNY",
      external_ref: "contended-supplier",
      amount_atoms: "1",
    });
    const locked = Promise.withResolvers<number>();
    const unlock = Promise.withResolvers<void>();
    const transaction = db.begin(async (tx) => {
      const cells = await tx<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM public.supplier_cells
        WHERE account_id = ${f.accountA.id} AND currency = 'CNY' AND balance_atoms = 1
        FOR NO KEY UPDATE
      `;
      expect(cells).toHaveLength(1);
      locked.resolve(cells[0]!.pid);
      await unlock.promise;
    });
    const request_id = crypto.randomUUID();
    let acquire: ReturnType<typeof f.ledger.acquireHold> | undefined;
    let waiting: Promise<string> | undefined;
    let stopped = false;
    try {
      const blocker = await Promise.race([
        locked.promise,
        transaction.then(() => {
          throw new Error("Expected the supplier cell lock to remain open");
        }),
      ]);
      acquire = f.ledger.acquireHold({
        request_id,
        attempt_id: crypto.randomUUID(),
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        customer_atoms: "2",
        supplier_atoms: "2",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "CNY",
        idempotency_key: null,
        fingerprint: "",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
        supplier_funding_hint: {
          revision: credit.funding_revision!,
          rejected_atoms: "2",
          expires_at_epoch_ms: Date.now() + 30_000,
        },
        clamp_to_budget: (budget) => {
          expect(budget).toBe(1n);
          return { clamped: true, output_bound: 1, customer_atoms: "1", supplier_atoms: "1" };
        },
      });
      const waitUntilBlocked = async () => {
        const deadline = Date.now() + 2_000;
        while (!stopped && Date.now() < deadline) {
          const [state] = await db<{ waiting: boolean }[]>`
            SELECT EXISTS(SELECT FROM pg_stat_activity
              WHERE datname = current_database() AND ${blocker}::int = ANY(pg_blocking_pids(pid))) AS waiting
          `;
          if (state?.waiting) return "waiting";
          await Bun.sleep(10);
        }
        return "did not wait for the funded cell";
      };
      waiting = waitUntilBlocked();
      expect(await Promise.race([acquire, waiting])).toBe("waiting");
    } finally {
      stopped = true;
      unlock.resolve();
      await Promise.all([transaction, waiting]);
      if (acquire) {
        const result = await acquire;
        if (result.ok) await f.ledger.releaseHold(request_id);
      }
    }
    expect(await acquire).toMatchObject({ ok: true, held_atoms: "1", effective_output_bound: 1 });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
  }));
