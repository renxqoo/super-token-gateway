import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import { acquireChatHold, withLedgerDb, seedFixture } from "./ledger-fixture.ts";

test("property: two wallets racing for fragmented supplier funds reserve only one full quote", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const other = await f.catalog.upsertBillingAccount({
      name: "concurrent-pool-wallet",
      currency: "PTS",
      rpm: 1000,
      tpm: 100000,
      concurrency: 500,
    });
    const accounts = [f.billingAccount, other];
    for (const account of accounts) {
      await f.ledger.creditWallet({
        billing_account_id: account.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "concurrent-pool-credit",
        amount_atoms: "1000",
      });
    }
    const results = await Promise.all(
      accounts.map((account) =>
        f.ledger.acquireHold({
          request_id: crypto.randomUUID(),
          attempt_id: crypto.randomUUID(),
          billing_account_id: account.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: "pool-race",
          fingerprint: "same-request-shape",
          customer_atoms: "100",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "600000",
          expires_at: new Date(Date.now() + 30_000).toISOString(),
        }),
      ),
    );
    const accepted = results.filter((result) => result.ok);
    expect(accepted).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({
      code: "supplier_insufficient_balance",
    });
    expect(
      await db`
      SELECT sum(balance_atoms)::text AS total, sum(reserved_atoms)::text AS held
      FROM public.supplier_cells WHERE account_id = ${f.accountA.id} AND currency = 'USD'
    `,
    ).toEqual([{ total: "1000000", held: "600000" }]);
    expect(
      await db`SELECT held_atoms::text FROM public.billing_holds WHERE idempotency_key = 'pool-race'`,
    ).toEqual([{ held_atoms: "100" }]);
    expect(await f.ledger.releaseHold(accepted[0]!.request_id)).toBe(true);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
  }));

test.each([
  { states: ["DISABLED"] },
  { states: ["DISABLED", "ACTIVE"] },
  { states: ["DISABLED", "ACTIVE", "DISABLED"] },
] as const)(
  "symptom: a leased precharge ignores supplier state transitions $states while waiting on a wallet lock",
  ({ states }) =>
    withLedgerDb(async (db) => {
      const fixture = await seedFixture(db);
      const ledger = createLedgerEngine(db, { leaseIdleReleaseMs: 60_000, batchWindowMs: 1 });
      const held: string[] = [];
      const expiry = new Date(Date.now() + 30_000).toISOString();
      async function acquire(requestId = crypto.randomUUID()) {
        const result = await ledger.acquireHold({
          request_id: requestId,
          attempt_id: crypto.randomUUID(),
          billing_account_id: fixture.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "",
          customer_atoms: "200",
          supplier_account_id: fixture.accountA.id,
          supplier_channel_id: fixture.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "100",
          expires_at: expiry,
        });
        if (result.ok) held.push(requestId);
        return result;
      }
      let pending: ReturnType<typeof acquire> | undefined;
      try {
        await ledger.rechargeSupplier({
          account_id: fixture.accountA.id,
          currency: "USD",
          external_ref: "supplier-disable-lease",
          amount_atoms: "500000000",
        });
        await ledger.creditWallet({
          billing_account_id: fixture.billingAccount.id,
          currency: "PTS",
          kind: "CASH",
          external_ref: "supplier-disable-cash",
          amount_atoms: "100000000",
        });
        const warmup = await Promise.all(Array.from({ length: 16 }, () => acquire()));
        expect(warmup.every((result) => result.ok)).toBe(true);
        const controlId = crypto.randomUUID();
        expect(await acquire(controlId)).toMatchObject({ ok: true });
        const [control] = await db`SELECT wallet_id, wallet_lease_id, supplier_lease_id
        FROM public.billing_holds WHERE request_id = ${controlId}`;
        expect(control?.wallet_lease_id).toBeTruthy();
        expect(control?.supplier_lease_id).toBeTruthy();
        const requestId = crypto.randomUUID();
        await db.begin(async (tx) => {
          const [blocker] = await tx`SELECT pg_backend_pid() AS pid FROM public.wallets
          WHERE id = ${control!.wallet_id} FOR NO KEY UPDATE`;
          pending = acquire(requestId);
          const deadline = performance.now() + 2_000;
          let waiting = false;
          do {
            const [row] = await db`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database()
              AND ${blocker!.pid} = ANY(pg_blocking_pids(pid))
          ) AS waiting`;
            waiting = row!.waiting;
            if (!waiting) await Bun.sleep(10);
          } while (!waiting && performance.now() < deadline);
          expect(waiting).toBe(true);
          for (const state of states) {
            expect(
              await fixture.catalog.upsertUpstreamAccount({
                id: fixture.accountA.id,
                name: fixture.accountA.name,
                state,
              }),
            ).toMatchObject({ state });
          }
        });
        const result = await pending;
        const holds =
          await db`SELECT state,held_atoms::text FROM public.billing_holds WHERE request_id = ${requestId}`;
        if (states.at(-1) === "ACTIVE") {
          expect(result).toMatchObject({ ok: true, request_id: requestId });
          expect([...holds]).toEqual([{ state: "HELD", held_atoms: "200" }]);
        } else {
          expect(result).toMatchObject({ ok: false, code: "supplier_unavailable" });
          expect(holds).toEqual([]);
        }
      } finally {
        await pending?.catch(() => undefined);
        for (const id of held) await ledger.releaseHold(id);
        await ledger.drain();
        await fixture.ledger.drain();
      }
      expect(await fixture.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    }),
);

test.each([
  [0, 1, false],
  [1, 0, false],
  [0, 1, true],
  [1, 0, true],
] as const)(
  "symptom: a hold waiting for funded cell %i blocks a settlement on reserved cell %i (same wallet=%s)",
  (blockedCell, reservedCell, same) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const other = await f.catalog.upsertBillingAccount({
        name: "waiting-wallet",
        currency: "PTS",
        rpm: 1000,
        tpm: 100000,
        concurrency: 500,
      });
      const acquire = (id: string, request: string, attempt: string) =>
        f.ledger.acquireHold({
          request_id: request,
          attempt_id: attempt,
          billing_account_id: id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "",
          customer_atoms: "200",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "100",
          expires_at: new Date(Date.now() + 30_000).toISOString(),
        });
      for (const account of [f.billingAccount, other]) {
        await f.ledger.creditWallet({
          billing_account_id: account.id,
          currency: "PTS",
          kind: "CASH",
          external_ref: account.id,
          amount_atoms: "2000",
        });
      }
      const request = crypto.randomUUID();
      const attempt = crypto.randomUUID();
      const waiting = crypto.randomUUID();
      let pending: ReturnType<typeof acquire> | undefined;
      let settlement: ReturnType<typeof f.ledger.commitTerminal> | undefined;
      try {
        await db`UPDATE public.supplier_cells SET balance_atoms = CASE WHEN cell = ${reservedCell} THEN 1000000 ELSE 0 END
          WHERE account_id = ${f.accountA.id} AND currency = 'USD'`;
        expect(await acquire(f.billingAccount.id, request, attempt)).toMatchObject({
          ok: true,
          supplier_cell: reservedCell,
          held_atoms: "200",
        });
        await db`UPDATE public.supplier_cells SET balance_atoms = CASE WHEN cell = ${blockedCell} THEN 999900 ELSE reserved_atoms END
          WHERE account_id = ${f.accountA.id} AND currency = 'USD'`;
        await db.begin(async (tx) => {
          const [blocker] = await tx`SELECT pg_backend_pid() AS pid FROM public.supplier_cells
            WHERE account_id = ${f.accountA.id} AND currency = 'USD' AND cell = ${blockedCell} FOR NO KEY UPDATE`;
          pending = acquire(same ? f.billingAccount.id : other.id, waiting, crypto.randomUUID());
          const deadline = performance.now() + 2000;
          for (;;) {
            const [row] = await db`SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                AND ${blocker!.pid} = ANY(pg_blocking_pids(pid))
            ) AS waiting`;
            if (row?.waiting) break;
            if (performance.now() >= deadline)
              throw new Error("Precharge did not reach the cell lock");
            await Bun.sleep(10);
          }
          settlement = f.ledger.commitTerminal({
            request_id: request,
            selected_attempt_id: attempt,
            channel_id: f.channelA.id,
            billing_price_id: f.flatBillingPrice.id,
            cost_version_id: f.costPrice.id,
            usage: { input_tokens: "60", output_tokens: "40" },
            billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
            billing_basis: "PROVIDER_USAGE",
            supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
            supplier_currency: "USD",
          });
          expect(await Promise.race([settlement, Bun.sleep(1500).then(() => null)])).toMatchObject({
            ok: true,
            customer_atoms: "100",
            supplier_cost_atoms: "50",
          });
          expect(
            await tx`SELECT spent_atoms::text FROM public.supplier_cells
            WHERE account_id = ${f.accountA.id} AND currency = 'USD' AND cell = ${reservedCell}
            FOR NO KEY UPDATE NOWAIT`,
          ).toEqual([{ spent_atoms: "50" }]);
        });
        expect(await pending).toMatchObject({
          ok: true,
          supplier_cell: blockedCell,
          held_atoms: "200",
        });
        expect(await f.ledger.releaseHold(waiting)).toBe(true);
      } finally {
        await Promise.allSettled([pending, settlement]);
        for (const id of [request, waiting]) await f.ledger.releaseHold(id);
        await f.ledger.drain();
      }
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    }),
);

test.each([0, 1])(
  "a second contender taking funded cell %i exhausts admission before the deadline",
  (cell) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        external_ref: "credit",
        amount_atoms: "1000",
      });
      await db`UPDATE public.supplier_cells SET balance_atoms=CASE WHEN cell=${cell} THEN 1000000 ELSE 0 END WHERE account_id=${f.accountA.id} AND currency='USD'`;
      const deadline = performance.now() + 4000;
      let pending: ReturnType<typeof acquireChatHold> | undefined;
      let completed = false;
      const waitForBlock = async (pid: number) => {
        while (!completed && performance.now() < deadline) {
          const [state] =
            await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`;
          if (state?.waiting) return;
          await Bun.sleep(2);
        }
        if (completed) throw new Error(JSON.stringify((await pending)?.res));
        throw new Error("admission did not reach the expected row lock");
      };
      const lockCell = async (tx: import("bun").SQL) => {
        const [owner] =
          await tx`SELECT pg_backend_pid() AS pid FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${cell} FOR NO KEY UPDATE`;
        return Number(owner!.pid);
      };
      try {
        await db.begin(async (second) => {
          let secondPid = 0;
          await db.begin(async (wallet) => {
            let walletPid = 0;
            await db.begin(async (first) => {
              const firstPid = await lockCell(first);
              pending = acquireChatHold(
                f.ledger,
                f,
                account,
                new Date(Date.now() + 60000).toISOString(),
                { admission: { signal: new AbortController().signal, deadline } },
              );
              void pending.then(
                () => {
                  completed = true;
                },
                () => {
                  completed = true;
                },
              );
              await waitForBlock(firstPid);
              const [owner] =
                await wallet`SELECT pg_backend_pid() AS pid FROM public.wallets WHERE billing_account_id=${account} FOR NO KEY UPDATE NOWAIT`;
              walletPid = Number(owner!.pid);
            });
            await waitForBlock(walletPid);
            secondPid = await lockCell(second);
          });
          await waitForBlock(secondPid);
        });
      } finally {
        await pending;
      }
      const result = await pending;
      expect(result?.res).toMatchObject({ ok: true, supplier_cell: cell, held_atoms: "200" });
      expect(await f.ledger.releaseHold(result!.requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);
