import { test } from "bun:test";
import assert from "node:assert/strict";
import { SQL } from "bun";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";
import { createLedgerEngine, type CommitTerminalInput } from "@gateway/ledger";

test("a locked settlement cannot mix usage or block unrelated charges at any batch position", () =>
  withLedgerDb(async (db, url) => {
    const f = await seedFixture(db),
      io = new SQL(url, { max: 4, connection: { statement_timeout: 120, lock_timeout: 5500 } });
    const ledger = createLedgerEngine(io, { enableLeases: false, batchWindowMs: 20 });
    try {
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "batch",
        amount_atoms: "10000",
      });
      const signatures = [
        [3, 2],
        [9, 6],
        [23, 8],
      ];
      for (const blockedIndex of [0, 1, 2]) {
        const items: (CommitTerminalInput & {
          usage: { input_tokens: string; output_tokens: string };
        })[] = [];
        for (const [input, output] of signatures) {
          const id = crypto.randomUUID(),
            attempt = crypto.randomUUID();
          const ok = await ledger.acquireHold({
            request_id: id,
            attempt_id: attempt,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: id,
            customer_atoms: "40",
            supplier_channel_id: f.channelA.id,
            supplier_account_id: f.accountA.id,
            supplier_currency: "USD",
            supplier_atoms: "25",
            expires_at: new Date(Date.now() + 120000).toISOString(),
          });
          assert.equal(ok.ok, true);
          items.push({
            request_id: id,
            selected_attempt_id: attempt,
            channel_id: f.channelA.id,
            billing_price_id: f.flatBillingPrice.id,
            cost_version_id: f.costPrice.id,
            usage: { input_tokens: String(input), output_tokens: String(output) },
            billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
            billing_basis: "PROVIDER_USAGE" as const,
            supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
            supplier_currency: "USD",
          });
        }
        const ready = Promise.withResolvers<number>(),
          unlock = Promise.withResolvers<void>();
        const locked = db
          .begin(async (tx) => {
            const [r] =
              await tx`SELECT pg_backend_pid() AS pid FROM public.billing_holds WHERE request_id=${items[blockedIndex]!.request_id} FOR UPDATE`;
            ready.resolve(r.pid);
            await unlock.promise;
          })
          .catch((e) => {
            ready.reject(e);
            throw e;
          });
        const pid = await ready.promise;
        const calls = items.map((x) => ledger.commitTerminal(x));
        const complete = Promise.allSettled(calls);
        try {
          const deadline = performance.now() + 5000;
          let waited = false;
          while (!waited && performance.now() < deadline) {
            const [r] =
              await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${pid}=ANY(pg_blocking_pids(pid))) AS waited`;
            waited = r.waited;
            if (!waited) await Bun.sleep(1);
          }
          assert.equal(waited, true);
          for (const j of [0, 1, 2].filter((i) => i !== blockedIndex)) {
            const settled = await calls[j]!;
            assert.equal(settled.ok, true);
            const [r] =
              await db`SELECT customer_atoms::text AS customer,supplier_cost_atoms::text AS supplier FROM public.billing_charges WHERE request_id=${items[j]!.request_id}`;
            assert.deepEqual(
              { ...r },
              { customer: ["5", "15", "31"][j], supplier: ["3", "8", "16"][j] },
            );
          }
        } finally {
          unlock.resolve();
          await locked;
        }
        await complete;
        for (const j of [2, 1, 0]) {
          const current = await ledger.commitTerminal(items[j]!);
          assert.equal(current.ok, true);
          const replay = await ledger.commitTerminal(items[j]!);
          assert.equal(replay.ok, true);
          assert.equal(replay.replayed, true);
          const rs =
            await db`SELECT customer_atoms::text AS customer,supplier_cost_atoms::text AS supplier,usage FROM public.billing_charges WHERE request_id=${items[j]!.request_id}`;
          assert.equal(rs.length, 1);
          assert.equal(rs[0].customer, ["5", "15", "31"][j]);
          assert.equal(rs[0].supplier, ["3", "8", "16"][j]);
          assert.equal(rs[0].usage.input_tokens, items[j]!.usage.input_tokens);
          assert.equal(rs[0].usage.output_tokens, items[j]!.usage.output_tokens);
        }
        assert.equal((await ledger.auditConservation()).ok, true);
      }
    } finally {
      await ledger.drain();
      await io.close();
    }
  }));
