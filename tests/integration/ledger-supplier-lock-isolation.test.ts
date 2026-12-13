import { expect, test } from "bun:test";
import { createLedgerEngine, createDatabase } from "@gateway/ledger";
import { acquireChatHold, makeChatCommit, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([null, "500"])(
  "waiting for a supplier cell blocks unrelated reservations on the same wallet with key cap %s",
  (limit) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      const key = await f.catalog.upsertApiKey({
        billing_account_id: account,
        name: "shared",
        verifier: "locked-cell-test",
        prefix: "stg_lock",
        spend_limit_atoms: limit,
      });
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        external_ref: "fund",
        amount_atoms: "1000",
      });
      const expires = new Date(Date.now() + 60_000).toISOString();
      const held = await acquireChatHold(f.ledger, f, account, expires, {
        api_key_id: key.id,
        idempotency_key: "held",
      });
      if (!held.res.ok) throw Error(held.res.code);
      const cell = held.res.supplier_cell;
      const commit = makeChatCommit(f, held.requestId, held.attemptId, account, "60", "40", {
        api_key_id: key.id,
      });
      let pending: ReturnType<typeof f.ledger.commitTerminal> | undefined;
      try {
        await db.begin(async (blocker) => {
          const [lock] =
            await blocker`SELECT pg_backend_pid() AS pid FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${cell} FOR NO KEY UPDATE`;
          expect(lock).toBeDefined();
          pending = f.ledger.commitTerminal(commit);
          void pending.catch(() => undefined);
          const deadline = performance.now() + 2500;
          let waiting = false;
          while (!waiting && performance.now() < deadline) {
            const [row] =
              await db`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${lock!.pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`;
            waiting = row!.waiting;
            if (!waiting) await Bun.sleep(5);
          }
          expect(waiting).toBe(true);
          const next = await acquireChatHold(f.ledger, f, account, expires, {
            api_key_id: key.id,
            idempotency_key: "concurrent",
          });
          if (!next.res.ok) throw new Error(next.res.code);
          expect(next.res.supplier_cell).not.toBe(cell);
          await f.ledger.releaseHold(next.requestId);
          const [wallet] =
            await blocker`SELECT id FROM public.wallets WHERE billing_account_id=${account} FOR NO KEY UPDATE NOWAIT`;
          expect(wallet).toBeDefined();
          const [available] =
            await blocker`SELECT id FROM public.api_keys WHERE id=${key.id} FOR NO KEY UPDATE NOWAIT`;
          expect(available).toBeDefined();
        });
      } finally {
        await pending;
      }
      expect(await pending).toMatchObject({
        ok: true,
        replayed: false,
        customer_atoms: "100",
        supplier_cost_atoms: "50",
      });
      expect(await f.ledger.commitTerminal(commit)).toMatchObject({ ok: true, replayed: true });
      expect(
        await db`SELECT available_atoms::text, reserved_atoms::text FROM public.wallets WHERE billing_account_id=${account}`,
      ).toEqual([{ available_atoms: "900", reserved_atoms: "0" }]);
    }),
);

test.each(["NOT_EXECUTED", "FINAL", "CUSTOMER"] as const)(
  "receipt %s waits for an unrelated supplier shard",
  (verdict) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        external_ref: "fund",
        amount_atoms: "1000",
      });
      const held = await acquireChatHold(
        f.ledger,
        f,
        account,
        new Date(Date.now() + 60000).toISOString(),
        {
          idempotency_key: "held",
          customer_price_version_id: f.flatBillingPrice.id,
          supplier_cost_version_id: f.costPrice.id,
        },
      );
      if (!held.res.ok) throw Error(held.res.code);
      const cell = held.res.supplier_cell;
      await f.ledger.markUnknown(held.requestId, new Map([[held.attemptId, "provider"]]));
      expect(
        await f.ledger.submitReconciliationReceipt({
          request_id: held.requestId,
          attempt_id: held.attemptId,
          account_id: f.accountA.id,
          channel_id: f.channelA.id,
          currency: "USD",
          provider_request_id: "provider",
          actor: "worker",
          evidence_ref: "invoice",
          ...(verdict === "NOT_EXECUTED"
            ? { verdict }
            : {
                verdict: "FINAL",
                supplier_cost_atoms: "75",
                ...(verdict === "CUSTOMER" && {
                  customer_usage: { input_tokens: "60", output_tokens: "40" },
                }),
              }),
        }),
      ).toEqual({ status: "accepted" });
      let receipt: ReturnType<typeof f.ledger.processReconciliation> | undefined;
      try {
        await db.begin(async (tx) => {
          const [blocker] =
            await tx`SELECT pg_backend_pid() AS pid FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell<>${cell} LIMIT 1 FOR UPDATE`;
          expect(blocker).toBeDefined();
          let done = false;
          receipt = f.ledger.processReconciliation(1);
          void receipt.then(
            () => {
              done = true;
            },
            () => {
              done = true;
            },
          );
          while (!done) {
            const [row] =
              await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${blocker!.pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`;
            expect(row!.waiting).toBe(false);
            if (!done) await Bun.sleep(5);
          }
          expect(await receipt).toEqual({ receipts: 1, waivers: 0 });
        });
      } finally {
        await receipt;
      }
      const [hold] =
        await db`SELECT state, supplier_holds->0->>'state' AS supplier FROM public.billing_holds WHERE request_id=${held.requestId}`;
      expect(hold).toEqual(
        verdict === "CUSTOMER"
          ? { state: "SETTLED", supplier: "SETTLED" }
          : verdict === "FINAL"
            ? { state: "UNKNOWN", supplier: "SETTLED" }
            : { state: "RELEASED", supplier: "RELEASED" },
      );
    }),
);

test("a previous overrun on the same cell strands an independently verified release", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      kind: "CASH",
      external_ref: "fund",
      amount_atoms: "10000",
    });
    const [count] =
      await db`SELECT count(*)::int AS n FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD'`;
    const seen = new Map<number, Awaited<ReturnType<typeof acquireChatHold>>>();
    for (let i = 0; i <= count!.n; i++) {
      const h = await acquireChatHold(
        f.ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60000).toISOString(),
      );
      if (!h.res.ok) throw new Error(h.res.code);
      if (h.res.replayed) throw new Error("Unexpected replay");
      const first = seen.get(h.res.supplier_cell);
      if (!first) {
        seen.set(h.res.supplier_cell, h);
        continue;
      }
      for (const item of [first, h]) await f.ledger.markUnknown(item.requestId);
      const common = { actor: "finance", reason: "verified supplier invoice" };
      expect(
        await f.ledger.resolveSupplierAttempt({
          ...common,
          request_id: first.requestId,
          attempt_id: first.attemptId,
          action: "SETTLE",
          supplier_cost_atoms: "1000100",
          evidence_ref: "overrun",
        }),
      ).toMatchObject({ ok: true });
      const release = () =>
        f.ledger.resolveSupplierAttempt({
          ...common,
          request_id: h.requestId,
          attempt_id: h.attemptId,
          action: "RELEASE",
          evidence_ref: "not-executed",
        });
      expect(await release()).toMatchObject({ ok: true, state: "RELEASED", replayed: false });
      expect(await release()).toMatchObject({ ok: true, state: "RELEASED", replayed: true });
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("1000100");
      return;
    }
    throw new Error("Expected two reservations on the same cell");
  }));

test.each([
  { status: null, output: false },
  { status: 499, output: false },
  { status: 503, output: false },
  { status: 499, output: true },
  { status: 200, output: false },
])(
  "lost delivery callback excludes a charged request from review (status=$status, output=$output)",
  ({ status, output }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        external_ref: "fund",
        amount_atoms: "1000",
      });
      const held = await acquireChatHold(
        f.ledger,
        f,
        account,
        new Date(Date.now() + 60000).toISOString(),
      );
      await db`INSERT INTO public.inference_request_logs (request_id,started_at,duration_ms,operation,attempts,status,diagnostics) VALUES (${held.requestId},now()-interval '1 hour',0,'chat','[]',${status},${output ? { business_output: true } : null}::jsonb)`;
      expect(
        await f.ledger.commitTerminal(
          makeChatCommit(f, held.requestId, held.attemptId, account, "60", "40"),
        ),
      ).toMatchObject({ ok: true });
      const cases = async () =>
        (await f.ledger.queryReconciliationCases({ filter: "review" })).data;
      await f.ledger.processReconciliation(1);
      expect(await cases()).toHaveLength(0);
      await db`UPDATE public.billing_holds SET closed_at=now()-interval '16 minutes' WHERE request_id=${held.requestId}`;
      await f.ledger.processReconciliation(1);
      if (output || status === 200) {
        expect(await cases()).toHaveLength(0);
        return;
      }
      expect((await cases())[0]).toMatchObject({
        request_id: held.requestId,
        delivery_review: { reason: "UNCONFIRMED" },
      });
      await f.ledger.resolveRequest({
        action: "CONFIRM_CHARGE",
        request_id: held.requestId,
        actor: "finance",
        reason: "Delivery verified",
      });
      await f.ledger.processReconciliation(1);
      expect(await cases()).toHaveLength(0);
    }),
);

test.each([0, 1])(
  "a busy cell at position %i prevents the rest of a shared settlement batch from committing",
  (blocked) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        amount_atoms: "10000",
        kind: "CASH",
        external_ref: "batch",
      });
      const items: { cell: number; commit: ReturnType<typeof makeChatCommit> }[] = [];
      for (let i = 0; i < 2; i++) {
        const held = await acquireChatHold(
          f.ledger,
          f,
          account,
          new Date(Date.now() + 60000).toISOString(),
          { idempotency_key: "item-" + i },
        );
        if (!held.res.ok || held.res.replayed) throw new Error("Missing hold");
        items.push({
          cell: held.res.supplier_cell,
          commit: makeChatCommit(f, held.requestId, held.attemptId, account, String(30 + i), "10"),
        });
      }
      expect(items[0]!.cell).not.toBe(items[1]!.cell);
      const ready = 1 - blocked;
      let settlements: Promise<unknown> | undefined;
      try {
        await db.begin(async (tx) => {
          const [lock] =
            await tx`SELECT pg_backend_pid() AS pid FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${items[blocked]!.cell} FOR UPDATE`;
          const calls = items.map((item) => f.ledger.commitTerminal(item.commit));
          settlements = Promise.all(calls);
          void settlements.catch(() => undefined);
          const end = performance.now() + 1500;
          let progress = false;
          while (performance.now() < end) {
            const [state] =
              await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${lock!.pid}::int=ANY(pg_blocking_pids(pid))) AS waiting,EXISTS(SELECT 1 FROM public.billing_charges WHERE request_id=${items[ready]!.commit.request_id}) AS charged`;
            if (state!.charged && state!.waiting) {
              progress = true;
              break;
            }
            await Bun.sleep(5);
          }
          expect(progress).toBe(true);
          expect(await calls[ready]).toMatchObject({
            ok: true,
            customer_atoms: String(40 + ready),
          });
        });
      } finally {
        await settlements;
      }
      expect(
        await db`SELECT customer_atoms::text AS amount FROM public.billing_charges ORDER BY amount`,
      ).toEqual([{ amount: "40" }, { amount: "41" }]);
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        unknown_holds: 0,
        open_holds: 0,
      });
    }),
);

test("repeated waits for a busy shard return to the customer wallet before the shard is free", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: account,
      currency: "PTS",
      kind: "CASH",
      external_ref: "repeat",
      amount_atoms: "1000",
    });
    const held = await acquireChatHold(
      f.ledger,
      f,
      account,
      new Date(Date.now() + 60000).toISOString(),
    );
    if (!held.res.ok) throw new Error(held.res.code);
    const { supplier_cell, wallet_id } = held.res;
    const commit = makeChatCommit(f, held.requestId, held.attemptId, account, "60", "40");
    let settlement: ReturnType<typeof f.ledger.commitTerminal> | undefined;
    try {
      await db.begin(async (supplier) => {
        const [shard] =
          await supplier`SELECT pg_backend_pid() AS pid FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${supplier_cell} FOR UPDATE`;
        settlement = f.ledger.commitTerminal(commit);
        void settlement.catch(() => undefined);
        async function nextWait(previous: string | null, customer: number) {
          const end = performance.now() + 1500;
          while (performance.now() < end) {
            const [wait] =
              await db`SELECT query_start::text AS started,${customer}::int=ANY(pg_blocking_pids(pid)) AS customer
               FROM pg_stat_activity WHERE datname=current_database()
               AND query_start IS DISTINCT FROM ${previous}::timestamptz
               AND pg_blocking_pids(pid) && ARRAY[${shard!.pid}::int,${customer}::int]`;
            if (wait) return wait;
            await Bun.sleep(3);
          }
          throw new Error("No further wait observed");
        }
        const first = await nextWait(null, -1);
        await db.begin(async (wallet) => {
          const [customer] =
            await wallet`SELECT pg_backend_pid() AS pid FROM public.wallets WHERE id=${wallet_id} FOR UPDATE`;
          const next = await nextWait(first.started, customer!.pid);
          expect(next.customer).toBe(false);
        });
      });
    } finally {
      await settlement;
    }
    expect(await settlement).toMatchObject({ ok: true, replayed: false, customer_atoms: "100" });
    expect(await f.ledger.commitTerminal(commit)).toMatchObject({ ok: true, replayed: true });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
  }));

test.each(["release", "pool", "redistributed"] as const)(
  "a busy supplier cell during %s locks customer funds or loses the pooled fallback",
  (action) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      const key = await f.catalog.upsertApiKey({
        billing_account_id: account,
        name: "shared",
        verifier: "release-wait-key",
        prefix: "stg_lock",
        spend_limit_atoms: "500",
      });
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        external_ref: "isolation",
        amount_atoms: "1000",
      });
      const expires = new Date(Date.now() + 60000).toISOString();
      const acquire = (amount: string) =>
        acquireChatHold(f.ledger, f, account, expires, {
          api_key_id: key.id,
          idempotency_key: "transaction",
          supplier_atoms: amount,
        });
      const first = action === "release" ? await acquire("100") : undefined;
      if (first && !first.res.ok) throw new Error(first.res.code);
      const target = first?.res.ok ? first.res.supplier_cell : 0;
      if (action === "redistributed")
        await db`UPDATE public.supplier_cells SET balance_atoms=CASE WHEN cell=0 THEN 1000000 ELSE 0 END WHERE account_id=${f.accountA.id} AND currency='USD'`;
      let pending: Promise<boolean> | undefined;
      try {
        await db.begin(async (tx) => {
          const [shard] =
            await tx`SELECT pg_backend_pid() AS pid FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${target} FOR UPDATE`;
          pending = first
            ? f.ledger.releaseHold(first.requestId)
            : acquire("800000").then(async ({ res, requestId }) => {
                if (!res.ok) throw new Error(res.code);
                return f.ledger.releaseHold(requestId);
              });
          void pending.catch(() => undefined);
          const end = performance.now() + 2000;
          for (;;) {
            const [wait] =
              await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${shard!.pid}::int=ANY(pg_blocking_pids(pid))) AS blocked`;
            if (wait!.blocked) break;
            if (performance.now() >= end) throw new Error("No supplier contention");
            await Bun.sleep(3);
          }
          if (action === "redistributed") {
            await tx`UPDATE public.supplier_cells SET balance_atoms=500000 WHERE account_id=${f.accountA.id} AND currency='USD' AND cell IN (0,1)`;
          } else {
            expect(
              await tx`SELECT reserved_atoms::text AS n FROM public.api_keys WHERE id=${key.id} FOR UPDATE NOWAIT`,
            ).toEqual([{ n: first ? "200" : "0" }]);
            expect(
              await tx`SELECT reserved_atoms::text AS n FROM public.wallets WHERE billing_account_id=${account} FOR UPDATE NOWAIT`,
            ).toEqual([{ n: first ? "200" : "0" }]);
          }
        });
      } finally {
        await pending;
      }
      expect(await pending).toBe(true);
      expect(await f.ledger.getWallet(account, "PTS")).toMatchObject({
        available_atoms: "1000",
        reserved_atoms: "0",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test("one gateway scatters consecutive funded reservations across a whole supplier lane", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const id = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: id,
      currency: "PTS",
      kind: "CASH",
      amount_atoms: "5000",
      external_ref: "spread",
    });
    const expires = new Date(Date.now() + 60000).toISOString();
    const cells = new Set<number>();
    const requests: string[] = [];
    async function reserve() {
      const h = await acquireChatHold(f.ledger, f, id, expires, {
        idempotency_key: crypto.randomUUID(),
      });
      if (!h.res.ok) throw Error(h.res.code);
      if (h.res.supplier_cell === null) throw Error("Missing supplier reservation");
      requests.push(h.requestId);
      return h.res.supplier_cell;
    }
    for (let i = 0; i < 12; i++) cells.add(await reserve());
    expect(cells.size).toBe(2);
    await db.begin(async (tx) => {
      const rows =
        await tx`SELECT cell FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=ANY(${[...cells]}::smallint[]) FOR UPDATE`;
      expect(rows).toHaveLength(2);
      expect(cells.has(await reserve())).toBe(false);
    });
    expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
      reserved_atoms: "1300",
    });
    for (const request of requests) expect(await f.ledger.releaseHold(request)).toBe(true);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each([175, 750])(
  "a %i ms supplier lock causes repeated transaction rollbacks while releasing one reservation",
  (duration) =>
    withLedgerDb(async (db, url) => {
      const f = await seedFixture(db);
      const id = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: id,
        currency: "PTS",
        kind: "CASH",
        amount_atoms: "500",
        external_ref: "short-lock",
      });
      const h = await acquireChatHold(f.ledger, f, id, new Date(Date.now() + 60000).toISOString());
      if (!h.res.ok) throw Error(h.res.code);
      const cell = h.res.supplier_cell;
      const single = createDatabase(url, 1);
      const ledger = createLedgerEngine(single, { enableLeases: false });
      async function rollbackCount() {
        await single`SELECT pg_stat_force_next_flush()`;
        const [stats] =
          await db`SELECT xact_rollback::int AS rollbacks FROM pg_stat_database WHERE datname=current_database()`;
        return Number(stats!.rollbacks);
      }
      try {
        const before = await rollbackCount();
        const [conn] = await single`SELECT pg_backend_pid() AS pid`;
        let release: Promise<boolean> | undefined;
        try {
          await db.begin(async (tx) => {
            const [lock] =
              await tx`SELECT clock_timestamp()::text AS start FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${cell} FOR UPDATE`;
            release = ledger.releaseHold(h.requestId);
            const end = performance.now() + 1300;
            let entered = false;
            while (!entered && performance.now() < end) {
              const [state] =
                await db`SELECT query_start>=${lock!.start}::timestamptz AS entered FROM pg_stat_activity WHERE pid=${conn!.pid}`;
              entered = state?.entered;
              if (!entered) await Bun.sleep(4);
            }
            expect(entered).toBe(true);
            await Bun.sleep(duration);
          });
        } finally {
          await release;
        }
        expect(await release).toBe(true);
        expect((await rollbackCount()) - before).toBeLessThanOrEqual(1);
        expect(await ledger.auditConservation()).toMatchObject({ ok: true });
      } finally {
        await ledger.drain();
        await single.close();
      }
    }),
);
