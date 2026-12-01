import { test } from "bun:test";
import assert from "node:assert/strict";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
const orders = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];
const funding = 1_000_000_000_000_000_000n;
test("partial refund permutations conserve atoms and exact terminal replays preserve supplier isolation", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "audit",
      kind: "CASH",
      amount_atoms: String(funding),
    });
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: "large-audit",
      amount_atoms: String(funding),
    });
    const charge = async (amount: bigint, reserve: bigint) => {
      const request = crypto.randomUUID(),
        attempt = crypto.randomUUID();
      const hold = await f.ledger.acquireHold({
        request_id: request,
        attempt_id: attempt,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: request,
        customer_atoms: String(amount),
        supplier_channel_id: f.channelA.id,
        supplier_account_id: f.accountA.id,
        supplier_currency: "USD",
        supplier_atoms: String(reserve),
        expires_at: new Date(Date.now() + 120_000).toISOString(),
      });
      assert.equal(hold.ok, true);
      const terminal = {
        request_id: request,
        selected_attempt_id: attempt,
        channel_id: f.channelA.id,
        billing_price_id: f.flatBillingPrice.id,
        cost_version_id: f.costPrice.id,
        usage: { input_tokens: String(amount), output_tokens: "0" },
        billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
        billing_basis: "PROVIDER_USAGE" as const,
        supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
        supplier_currency: "USD",
      };
      const receipt = await f.ledger.commitTerminal(terminal);
      assert.equal(receipt.ok, true);
      assert.equal(receipt.customer_atoms, String(amount));
      assert.equal(receipt.supplier_cost_atoms, String((amount + 1n) / 2n));

      return { request, id: receipt.charge_id, terminal };
    };

    for (const total of [5n, 21n, 9_007_199_254_740_993n]) {
      for (const order of orders) {
        const c = await charge(total, (total + 1n) / 2n);
        const parts = [1n, 2n, total - 3n],
          ids = new Map<number, string>();
        let refunded = 0n;
        const runRefund = (k: number) =>
          f.ledger.refundCharge({
            charge_id: c.id,
            external_ref: `audit-${k}`,
            amount_atoms: String(parts[k]),
            reason: "partial refund proof",
          });
        for (const k of order) {
          const ans = await runRefund(k);
          assert.equal(ans.replayed, false);
          ids.set(k, ans.operation_id);
          refunded += parts[k]!;
          const [state] =
            await db`SELECT refunded_atoms::text AS amount FROM public.billing_charges WHERE id=${c.id}`;
          assert.equal(state.amount, String(refunded));
        }
        for (const k of order.toReversed()) {
          const r = await runRefund(k);
          assert.equal(r.replayed, true);
          assert.equal(r.operation_id, ids.get(k));
          assert.equal(r.refunded_atoms, String(parts[k]));
        }
        await assert.rejects(
          f.ledger.refundCharge({
            charge_id: c.id,
            external_ref: "over",
            amount_atoms: "1",
            reason: "exceeds",
          }),
          /exceeds remaining/,
        );
        const events =
          await db`SELECT payload->>'operation_id' AS id,payload->>'delta_atoms' AS delta FROM public.outbox_events WHERE request_id=${c.request}::uuid AND kind='billing.refunded'`;
        assert.deepEqual(
          events.map((x: { id: string; delta: string }) => [x.id, x.delta]).sort(),
          order.map((k) => [ids.get(k), String(-parts[k]!)]).sort(),
        );
        const wallet = await f.ledger.getWallet(f.billingAccount.id, "PTS");
        assert.equal(BigInt(wallet!.available_atoms) + BigInt(wallet!.reserved_atoms), funding);
        assert.equal(wallet!.spent_atoms, "0");
      }
    }
    assert.equal((await f.ledger.auditConservation()).ok, true);

    for (const reserve of [2n, 13n, 211n]) {
      for (const diff of [-1n, 0n, 1n]) {
        const actual = reserve + diff;
        const [current] =
          await db`SELECT state FROM public.upstream_accounts WHERE id=${f.accountA.id}`;
        if (current.state === "RECONCILE_REQUIRED")
          await f.catalog.upsertUpstreamAccount({
            id: f.accountA.id,
            name: f.accountA.name,
            state: "ACTIVE",
            expected_state: "RECONCILE_REQUIRED",
          });
        const [start] = await db`SELECT version::text AS n FROM public.config_epoch WHERE id=1`;
        const c = await charge(actual * 2n, reserve);
        const replay = await f.ledger.commitTerminal(c.terminal);
        assert.equal(replay.ok, true);
        assert.equal(replay.replayed, true);
        const [r] =
          await db`SELECT a.state,e.version::text AS n,(SELECT count(*)::int FROM public.billing_charges WHERE request_id=${c.request}) AS count FROM public.upstream_accounts a CROSS JOIN public.config_epoch e WHERE a.id=${f.accountA.id} AND e.id=1`;
        assert.equal(r.state, diff > 0n ? "RECONCILE_REQUIRED" : "ACTIVE");
        assert.equal(BigInt(r.n) - BigInt(start.n), diff > 0n ? 1n : 0n);
        assert.equal(r.count, 1);
      }
    }
    assert.equal((await f.ledger.auditConservation()).ok, true);
  }));
