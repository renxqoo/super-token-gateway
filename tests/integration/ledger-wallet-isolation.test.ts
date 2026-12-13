import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import { acquireChatHold, makeChatCommit, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

async function whileBlocked<T>(work: Promise<T>, action: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(`unrelated ${action} blocked by hot wallet`)), 1200);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test.each(["acquire", "settle", "sustained", "replay"] as const)(
  "a busy wallet stalls %s on a separate funded wallet",
  (stage) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const hot = "10000000-0000-4000-8000-000000000001";
      const cold = "10000000-0000-4000-8000-000000000003";
      for (const id of [hot, cold]) {
        await f.catalog.upsertBillingAccount({
          id,
          name: id,
          currency: "PTS",
          rpm: 10000,
          tpm: 1000000,
          concurrency: 500,
        });
        await f.ledger.creditWallet({
          billing_account_id: id,
          currency: "PTS",
          kind: "CASH",
          amount_atoms: "5000",
          external_ref: id,
        });
      }
      const expires = new Date(Date.now() + 60000).toISOString();
      async function reserve(id: string) {
        const h = await acquireChatHold(f.ledger, f, id, expires, {
          idempotency_key: crypto.randomUUID(),
        });
        if (!h.res.ok) throw Error(h.res.code);
        return makeChatCommit(f, h.requestId, h.attemptId, id);
      }
      const settle = async (input: Awaited<ReturnType<typeof reserve>>) => {
        expect(await f.ledger.commitTerminal(input)).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: "100",
        });
      };
      await Promise.all(
        (await Promise.all(Array.from({ length: 6 }, () => reserve(hot)))).map(settle),
      );
      if (stage === "replay") {
        const item = await reserve(cold);
        await settle(item);
        for (let i = 0; i < 2; i++)
          expect(await f.ledger.commitTerminal(item)).toMatchObject({
            ok: true,
            replayed: true,
            customer_atoms: "100",
          });
      }
      const settling = stage === "settle" || stage === "replay";
      async function action(id: string) {
        if (!settling)
          return async () => {
            await reserve(id);
          };
        const input = await reserve(id);
        return () => settle(input);
      }
      const blocked = await action(hot);
      const independent = await action(cold);
      const jobs: Promise<void>[] = [];
      try {
        await db.begin(async (tx) => {
          const [lock] =
            await tx`SELECT pg_backend_pid() AS pid FROM public.wallets WHERE billing_account_id=${hot} FOR NO KEY UPDATE`;
          jobs.push(blocked());
          const deadline = performance.now() + 2200;
          let waiting = false;
          while (!waiting && performance.now() < deadline) {
            const [row] =
              await db`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${lock!.pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`;
            waiting = row!.waiting;
            if (!waiting) await Bun.sleep(5);
          }
          expect(waiting).toBe(true);
          if (stage === "sustained") {
            await Bun.sleep(1050);
            jobs.push(blocked());
            await Bun.sleep(1050);
            jobs.push(blocked());
          }
          const progress = independent();
          jobs.push(progress);
          await whileBlocked(progress, stage);
        });
      } finally {
        await Promise.all(jobs);
      }
      const reserved = !settling ? "200" : "0";
      expect(
        await db`SELECT available_atoms::text,reserved_atoms::text FROM public.wallets WHERE billing_account_id IN (${hot},${cold}) ORDER BY billing_account_id`,
      ).toEqual([
        {
          available_atoms: stage === "sustained" ? "3800" : stage === "acquire" ? "4200" : "4300",
          reserved_atoms: stage === "sustained" ? "600" : reserved,
        },
        { available_atoms: stage === "settle" ? "4900" : "4800", reserved_atoms: reserved },
      ]);
    }),
);

test("two gateways waiting on the same wallet tie up both independent API keys", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: account,
      currency: "PTS",
      kind: "CASH",
      external_ref: "shared",
      amount_atoms: "500",
    });
    const keys = await Promise.all(
      ["first", "second"].map((name) =>
        f.catalog.upsertApiKey({
          billing_account_id: account,
          name,
          verifier: crypto.randomUUID(),
          prefix: "stg_" + name,
          spend_limit_atoms: "250",
        }),
      ),
    );
    const other = createLedgerEngine(db, { enableLeases: false });
    const pending: ReturnType<typeof acquireChatHold>[] = [];
    try {
      await db.begin(async (tx) => {
        await tx`SELECT id FROM public.wallets WHERE billing_account_id=${account} FOR NO KEY UPDATE`;
        for (const [i, ledger] of [f.ledger, other].entries()) {
          pending.push(
            acquireChatHold(ledger, f, account, new Date(Date.now() + 60000).toISOString(), {
              idempotency_key: crypto.randomUUID(),
              api_key_id: keys[i]!.id,
            }),
          );
          const end = performance.now() + 1500;
          let count = 0;
          while (count <= i && performance.now() < end) {
            const [row] =
              await db`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`;
            count = row!.n;
            if (count <= i) await Bun.sleep(5);
          }
          expect(count).toBe(i + 1);
        }
        const available =
          await tx`SELECT id FROM public.api_keys WHERE id=${keys[1]!.id} FOR NO KEY UPDATE SKIP LOCKED`;
        expect(available).toHaveLength(1);
      });
    } finally {
      await Promise.all(pending);
      await other.drain();
    }
    for (const h of await Promise.all(pending)) {
      expect(h.res).toMatchObject({ ok: true, replayed: false });
      expect(await f.ledger.releaseHold(h.requestId)).toBe(true);
    }
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test("one gateway waiting on USD prevents another from spending independent points on the same account", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account = f.billingAccount.id;
    for (const currency of ["PTS", "USD"])
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency,
        kind: "CASH",
        external_ref: currency,
        amount_atoms: "500",
      });
    const other = createLedgerEngine(db, { enableLeases: false });
    const expires = new Date(Date.now() + 60000).toISOString();
    const jobs: ReturnType<typeof acquireChatHold>[] = [];
    try {
      await db.begin(async (tx) => {
        const [blocker] =
          await tx`SELECT pg_backend_pid() AS pid FROM public.wallets WHERE billing_account_id=${account} AND currency='USD' FOR NO KEY UPDATE`;
        jobs.push(
          acquireChatHold(f.ledger, f, account, expires, {
            currency: "USD",
            idempotency_key: "usd",
          }),
        );
        const deadline = performance.now() + 1500;
        let waiting = false;
        while (!waiting && performance.now() < deadline) {
          const [row] =
            await db`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${blocker!.pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`;
          waiting = row!.waiting;
          if (!waiting) await Bun.sleep(5);
        }
        expect(waiting).toBe(true);
        const points = acquireChatHold(other, f, account, expires, { idempotency_key: "points" });
        jobs.push(points);
        const result = await whileBlocked(points, "points reservation");
        expect(result.res).toMatchObject({ ok: true, replayed: false });
      });
    } finally {
      await Promise.all(jobs);
      await other.drain();
    }
    for (const h of await Promise.all(jobs)) {
      expect(h.res).toMatchObject({ ok: true, replayed: false });
      expect(await f.ledger.releaseHold(h.requestId)).toBe(true);
    }
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each([0, 1])(
  "a released supplier retry remains behind an unrelated blocked wallet in lane %i",
  (lane) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const commits = [];
      for (const offset of [1, 3]) {
        const id = "10000000-0000-4000-8000-00000000000" + (lane + offset);
        await f.catalog.upsertBillingAccount({
          id,
          name: id,
          currency: "PTS",
          rpm: 10000,
          tpm: 1000000,
          concurrency: 500,
        });
        await f.ledger.creditWallet({
          billing_account_id: id,
          currency: "PTS",
          kind: "CASH",
          amount_atoms: "500",
          external_ref: id,
        });
        const held = await acquireChatHold(
          f.ledger,
          f,
          id,
          new Date(Date.now() + 60000).toISOString(),
          { idempotency_key: id },
        );
        if (!held.res.ok) throw new Error(held.res.code);
        commits.push({
          cell: held.res.supplier_cell,
          wallet: held.res.wallet_id,
          input: makeChatCommit(f, held.requestId, held.attemptId, id),
        });
      }
      const prior = commits[0]!;
      const other = commits[1]!;
      const jobs: ReturnType<typeof f.ledger.commitTerminal>[] = [];
      async function waitBehind(pid: number) {
        const end = performance.now() + 2500;
        while (performance.now() < end) {
          const [row] =
            await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`;
          if (row!.waiting) return;
          await Bun.sleep(3);
        }
        throw Error("Missing competing settlement");
      }
      try {
        await db.begin(async (wallet) => {
          const [w] =
            await wallet`SELECT pg_backend_pid() AS pid FROM public.wallets WHERE id=${other.wallet} FOR NO KEY UPDATE`;
          await db.begin(async (cell) => {
            const [s] =
              await cell`SELECT pg_backend_pid() AS pid FROM public.supplier_cells WHERE account_id=${f.accountA.id} AND currency='USD' AND cell=${prior.cell} FOR NO KEY UPDATE`;
            jobs.push(f.ledger.commitTerminal(prior.input));
            await waitBehind(s!.pid);
            jobs.push(f.ledger.commitTerminal(other.input));
            await waitBehind(w!.pid);
          });
          expect(await whileBlocked(jobs[0]!, "old settlement")).toMatchObject({
            ok: true,
            customer_atoms: "100",
            replayed: false,
          });
        });
      } finally {
        await Promise.all(jobs);
      }
      expect(await jobs[1]).toMatchObject({ ok: true, customer_atoms: "100", replayed: false });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([1, 3])(
  "settlement waiting for diagnostics blocks unrelated publication on the same shard (version %i)",
  (version) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = f.billingAccount.id;
      await f.ledger.creditWallet({
        billing_account_id: account,
        currency: "PTS",
        kind: "CASH",
        amount_atoms: "500",
        external_ref: "outbox",
      });
      const h = await acquireChatHold(
        f.ledger,
        f,
        account,
        new Date(Date.now() + 60000).toISOString(),
        { idempotency_key: "direct" },
      );
      if (!h.res.ok) throw Error(h.res.code);
      const commit = makeChatCommit(f, h.requestId, h.attemptId, account, "60", "40", {
        diagnostics: {
          request_id: h.requestId,
          attempt_id: h.attemptId,
          write_version: version,
          details: { order: 1, channel: "test" },
        },
      });
      const event = crypto.randomUUID();
      let pending: ReturnType<typeof f.ledger.commitTerminal> | undefined;
      try {
        await db.begin(async (blocker) => {
          const [lock] = await blocker`SELECT pg_backend_pid() AS pid`;
          await blocker`LOCK TABLE public.inference_attempt_diagnostics IN ACCESS EXCLUSIVE MODE`;
          pending = f.ledger.commitTerminal(commit);
          void pending.catch(() => undefined);
          const end = performance.now() + 2000;
          for (;;) {
            const [row] =
              await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${lock!.pid}::int=ANY(pg_blocking_pids(pid))) AS waiting`;
            if (row!.waiting) break;
            if (performance.now() >= end) throw Error("Missing pending settlement");
            await Bun.sleep(3);
          }
          await db.begin(async (other) => {
            await other`SET LOCAL lock_timeout='500ms'`;
            await other`INSERT INTO public.outbox_events(event_id, kind, billing_account_id, payload) VALUES (${event},'billing.settled',${account},'{}')`;
          });
          expect(
            await db`SELECT id FROM public.billing_charges WHERE request_id=${h.requestId}`,
          ).toHaveLength(0);
        });
      } finally {
        await pending;
      }
      expect(await pending).toMatchObject({ ok: true, replayed: false });
      const storedVersion = () =>
        db`SELECT write_version::int FROM public.inference_attempt_diagnostics WHERE attempt_id=${h.attemptId}`;
      expect(await storedVersion()).toEqual([{ write_version: version }]);
      const replay = {
        ...commit,
        diagnostics: { ...commit.diagnostics!, write_version: version + 1 },
      };
      expect(await f.ledger.commitTerminal(replay)).toMatchObject({ ok: true, replayed: true });
      expect(
        await db`SELECT e.request_id FROM public.outbox_events e WHERE event_id=${event} OR request_id=${h.requestId} ORDER BY seq`,
      ).toEqual([{ request_id: null }, { request_id: h.requestId }]);
      expect(await storedVersion()).toEqual([{ write_version: version + 1 }]);
    }),
);
