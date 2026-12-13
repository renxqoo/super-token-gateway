import { expect, test } from "bun:test";
import { createDatabase, createLedgerEngine, migrate } from "@gateway/ledger";
import {
  acquireChatHold,
  makeChatCommit,
  seedFixture,
  warmChatLeases,
  withLedgerDb,
} from "./ledger-fixture.ts";

async function setup(db: Parameters<typeof seedFixture>[0]) {
  const f = await seedFixture(db);
  const id = f.billingAccount.id;
  const expiry = new Date(Date.now() + 60000).toISOString();
  await f.ledger.creditWallet({
    billing_account_id: id,
    currency: "PTS",
    kind: "CASH",
    amount_atoms: "100000000",
    external_ref: "rollup",
  });
  await f.ledger.rechargeSupplier({
    account_id: f.accountA.id,
    currency: "USD",
    amount_atoms: "500000000",
    external_ref: "rollup-supplier",
  });
  const hold = (amount: number, ledger = f.ledger) =>
    acquireChatHold(ledger, f, id, expiry, { supplier_atoms: String(amount) });
  const enable = () => db`INSERT INTO public.inference_risk_limits
    (scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
    VALUES ('PLATFORM','*','USD','ENFORCE',500,250),
      ('BILLING_ACCOUNT',${id},'USD','ENFORCE',500,250),
      ('SUPPLIER',${f.accountA.id},'USD','SHADOW',250,250)`;
  return { f, id, expiry, hold, enable };
}

test("symptom: unrelated history maintenance blocks new funded holds while risk limits are enabled", () =>
  withLedgerDb(async (db, url) => {
    const { f, id, hold, enable } = await setup(db);
    const history = await hold(100);
    expect(history.res.ok).toBe(true);
    expect(
      await f.ledger.commitTerminal(makeChatCommit(f, history.requestId, history.attemptId, id)),
    ).toMatchObject({ ok: true });
    await enable();
    const session = createDatabase(url, 1);
    const ledger = createLedgerEngine(session, { enableLeases: false });
    try {
      await session`SET statement_timeout = '500ms'`;
      const control = await hold(200, ledger);
      expect(control.res.ok).toBe(true);
      await db.begin(async (tx) => {
        await tx`LOCK TABLE public.billing_charges IN ACCESS EXCLUSIVE MODE`;
        expect((await hold(250, ledger)).res).toMatchObject({ ok: true });
        expect((await hold(1, ledger)).res).toMatchObject({
          ok: false,
          code: "risk_budget_exhausted",
        });
      });
    } finally {
      await ledger.drain();
      await session.close();
    }
  }));

async function assertRollup(
  db: Parameters<typeof seedFixture>[0],
  pending: number,
  booked: number,
) {
  const rows = await db`SELECT scope, pending_atoms::text,booked_atoms::text,invalid_claims::int
    FROM public.inference_risk_totals ORDER BY scope`;
  expect(rows).toEqual(
    ["BILLING_ACCOUNT", "PLATFORM", "SUPPLIER"].map((scope) => ({
      scope,
      pending_atoms: String(pending),
      booked_atoms: String(booked),
      invalid_claims: 0,
    })),
  );
  await assertAuditMatches(db);
}

async function assertAuditMatches(db: Parameters<typeof seedFixture>[0], context?: string) {
  const differences = await db`
    (SELECT * FROM public.inference_risk_audit EXCEPT ALL SELECT * FROM public.inference_risk_totals)
    UNION ALL
    (SELECT * FROM public.inference_risk_totals EXCEPT ALL SELECT * FROM public.inference_risk_audit)`;
  expect(differences, context).toEqual([]);
}

test("property: a live migration counts prior costs and unknown claims once, including late settlement and period changes", () =>
  withLedgerDb(
    async (db) => {
      const { f, id, hold, enable } = await setup(db);
      await enable();
      const known = await hold(150);
      const unclear = await hold(90);
      expect(known.res.ok && unclear.res.ok).toBe(true);
      expect(
        await f.ledger.commitTerminal(makeChatCommit(f, known.requestId, known.attemptId, id)),
      ).toMatchObject({
        ok: true,
        supplier_cost_atoms: "50",
      });
      expect(await f.ledger.markUnknown(unclear.requestId)).toBe(true);
      await migrate(db);
      await assertRollup(db, 90, 50);
      await db`UPDATE public.inference_risk_limits SET cost_since=statement_timestamp()`;
      await assertRollup(db, 90, 0);
      const resolve = () =>
        f.ledger.resolveSupplierAttempt({
          request_id: unclear.requestId,
          attempt_id: unclear.attemptId,
          action: "SETTLE",
          supplier_cost_atoms: "64",
          evidence_ref: "receipt",
          reason: "Statement arrived",
          actor: "finance",
        });
      expect(await resolve()).toMatchObject({ ok: true, replayed: false });
      expect(await resolve()).toMatchObject({ ok: true, replayed: true });
      await assertRollup(db, 0, 64);
      await db`UPDATE public.inference_risk_limits SET cost_since='-infinity'`;
      await assertRollup(db, 0, 114);
      await db`DELETE FROM public.inference_risk_limits`;
      expect(await db`SELECT * FROM public.inference_risk_totals`).toEqual([]);
      await enable();
      await assertRollup(db, 0, 114);
    },
    (db) => migrate(db, 2026121304),
  ));

test("property: a shared leased journal replaces every open claim once across shadow and enforced scopes", () =>
  withLedgerDb(async (db) => {
    const { f, id, hold, enable, expiry } = await setup(db);
    await warmChatLeases(f.ledger, f, id, expiry);
    await enable();
    const items = await Promise.all(Array.from({ length: 5 }, () => hold(100)));
    expect(items.every((x) => x.res.ok)).toBe(true);
    await assertRollup(db, 500, 0);
    expect((await hold(1)).res).toMatchObject({ ok: false, code: "risk_budget_exhausted" });
    const commits = items.map((x) => makeChatCommit(f, x.requestId, x.attemptId, id));
    const settle = () => Promise.all(commits.map((x) => f.ledger.commitTerminal(x)));
    const charges = await settle();
    expect(charges.every((c) => c.ok && c.supplier_cost_atoms === "50")).toBe(true);
    const combined = await db`SELECT e.journal_id FROM public.ledger_entries e
      JOIN public.billing_charges c ON c.supplier_journal_id=e.journal_id
      WHERE e.request_id IS NULL AND e.account='upstream:expense' GROUP BY e.journal_id HAVING count(*)>1`;
    expect(combined.length).toBeGreaterThan(0);
    await assertRollup(db, 0, 250);
    expect((await settle()).every((x) => x.ok)).toBe(true);
    await assertRollup(db, 0, 250);
    await db`UPDATE public.inference_risk_limits SET mode='ENFORCE' WHERE scope='SUPPLIER'`;
    expect((await hold(1)).res).toMatchObject({ ok: false, code: "risk_budget_exhausted" });
    await db`UPDATE public.inference_risk_limits SET mode='SHADOW' WHERE scope='SUPPLIER'`;
    const last = await hold(250);
    expect(last.res.ok).toBe(true);
    await assertRollup(db, 250, 250);
    await f.ledger.releaseHold(last.requestId);
    await assertRollup(db, 0, 250);
  }));

test("property: switching suppliers moves only confirmed releases and preserves the other supplier's pending amount", () =>
  withLedgerDb(async (db) => {
    const { f, hold, enable } = await setup(db);
    await enable();
    const first = await hold(180);
    expect(first.res.ok).toBe(true);
    const nextId = crypto.randomUUID();
    const change = (amount: number) =>
      f.ledger.switchSupplierAttempt({
        request_id: first.requestId,
        failed_attempt_id: first.attemptId,
        failed_outcome: "UNKNOWN",
        next_attempt_id: nextId,
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: String(amount),
      });
    expect(await change(71)).toMatchObject({ ok: false, code: "risk_budget_exhausted" });
    await assertRollup(db, 180, 0);
    expect(await change(70)).toMatchObject({ ok: true });
    const expected =
      await db`SELECT scope, pending_atoms::int FROM public.inference_risk_totals ORDER BY scope`;
    expect(expected).toEqual([
      { scope: "BILLING_ACCOUNT", pending_atoms: 250 },
      { scope: "PLATFORM", pending_atoms: 250 },
      { scope: "SUPPLIER", pending_atoms: 180 },
    ]);
    expect(await f.ledger.releaseHold(first.requestId, "CUSTOMER")).toBe(true);
    expect(
      await db`SELECT scope, pending_atoms::int FROM public.inference_risk_totals ORDER BY scope`,
    ).toEqual(expected);
    expect(
      await f.ledger.resolveSupplierAttempt({
        request_id: first.requestId,
        attempt_id: nextId,
        action: "RELEASE",
        evidence_ref: "second-free",
        reason: "No supplier cost",
        actor: "finance",
      }),
    ).toMatchObject({ ok: true, state: "RELEASED" });
    await assertRollup(db, 180, 0);
  }));

test("symptom: enabling limits waits on a journal writer that still needs to finish a hold transition", () =>
  withLedgerDb(async (db) => {
    const { hold, enable } = await setup(db);
    const pending = await hold(80);
    expect(pending.res.ok).toBe(true);
    await enable();
    await db.begin(async (writer) => {
      const rows =
        await writer`SELECT state FROM public.billing_holds WHERE request_id=${pending.requestId}::uuid FOR NO KEY UPDATE`;
      expect(rows).toEqual([{ state: "HELD" }]);
      await writer`LOCK TABLE ONLY public.ledger_entries, public.funding_operations IN ROW EXCLUSIVE MODE`;
      await db.begin(async (admin) => {
        await admin`SET LOCAL lock_timeout='500ms'`;
        await admin`UPDATE public.inference_risk_limits SET cost_since=statement_timestamp()`;
      });
      await writer`UPDATE public.billing_holds SET expires_at=expires_at WHERE request_id=${pending.requestId}::uuid`;
    });
    await assertRollup(db, 80, 0);
  }));

async function waitForWriter(db: Parameters<typeof seedFixture>[0], pid: number) {
  const deadline = performance.now() + 2000;
  let waiting = false;
  while (!waiting && performance.now() < deadline) {
    const [row] =
      await db`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
            AND ${pid}::int = ANY(pg_blocking_pids(pid))) AS waiting`;
    waiting = row!.waiting;
    if (!waiting) await Bun.sleep(5);
  }
  expect(waiting).toBe(true);
}

test("symptom: a writer waiting for the platform allowance blocks account reconciliation in reverse order", () =>
  withLedgerDb(async (db) => {
    const { hold, enable } = await setup(db);
    await enable();
    let pending: ReturnType<typeof hold> | undefined;
    try {
      await db.begin(async (tx) => {
        const [blocker] =
          await tx`SELECT pg_backend_pid() AS pid FROM public.inference_risk_totals WHERE scope='PLATFORM' FOR UPDATE`;
        pending = hold(100);
        await waitForWriter(db, blocker!.pid);
        expect(
          await tx`SELECT scope FROM public.inference_risk_totals WHERE scope='BILLING_ACCOUNT' FOR UPDATE NOWAIT`,
        ).toHaveLength(1);
      });
      expect((await pending)?.res.ok).toBe(true);
      await assertRollup(db, 100, 0);
    } finally {
      await pending;
    }
  }));

for (const isolation of ["read committed", "repeatable read"] as const) {
  test(`property: a ${isolation} adjustment racing policy activation cannot commit without charging the new budget`, () =>
    withLedgerDb(async (db, url) => {
      const { f, id, hold, enable } = await setup(db);
      const item = await hold(10);
      expect(item.res.ok).toBe(true);
      expect(
        await f.ledger.commitTerminal(makeChatCommit(f, item.requestId, item.attemptId, id)),
      ).toMatchObject({ ok: true, supplier_cost_atoms: "50" });
      const session = createDatabase(url, 1);
      const ledger = createLedgerEngine(session, { enableLeases: false });
      const adjust = () =>
        ledger.adjustSupplierBalance({
          account_id: f.accountA.id,
          currency: "USD",
          external_ref: `supplier-overrun:${item.requestId}:${item.attemptId}`,
          delta_atoms: "-12",
          reason: "Statement correction",
        });
      let pending: ReturnType<typeof adjust> | undefined;
      try {
        await session`SELECT set_config('default_transaction_isolation', ${isolation}, false)`;
        await db.begin(async (tx) => {
          const [blocker] = await tx`SELECT pg_backend_pid() AS pid FROM public.billing_holds
            WHERE request_id=${item.requestId}::uuid FOR NO KEY UPDATE`;
          pending = adjust();
          await waitForWriter(db, blocker!.pid);
          await enable();
          await assertRollup(db, 0, 50);
        });
        if (isolation === "repeatable read") {
          await expect(pending!).rejects.toThrow(
            "Inference limits require read committed isolation",
          );
          await assertRollup(db, 0, 50);
          await session`RESET default_transaction_isolation`;
          expect(await adjust()).toMatchObject({ replayed: false });
        } else {
          expect(await pending).toMatchObject({ replayed: false });
        }
        await assertRollup(db, 0, 62);
        expect(await adjust()).toMatchObject({ replayed: true });
        await assertRollup(db, 0, 62);
      } finally {
        await Promise.allSettled([pending]);
        await ledger.drain();
        await session.close();
      }
    }));
}

test("symptom: manual settlement crossing the platform cutoff locks supplier totals ahead of platform pending funds", () =>
  withLedgerDb(async (db) => {
    const { f, hold, enable } = await setup(db);
    const item = await hold(100);
    expect(item.res.ok).toBe(true);
    expect(await f.ledger.markUnknown(item.requestId)).toBe(true);
    const settle = () =>
      f.ledger.resolveSupplierAttempt({
        request_id: item.requestId,
        attempt_id: item.attemptId,
        action: "SETTLE",
        supplier_cost_atoms: "50",
        evidence_ref: "prior",
        reason: "Earlier usage",
        actor: "finance",
      });
    let pending: ReturnType<typeof settle> | undefined;
    try {
      await db.begin(async (control) => {
        const [platform] = await db.begin(async (tx) => {
          const [blocker] =
            await tx`SELECT pg_backend_pid() AS pid FROM public.billing_holds WHERE request_id=${item.requestId}::uuid FOR NO KEY UPDATE`;
          pending = settle();
          await waitForWriter(db, blocker!.pid);
          await enable();
          await db`UPDATE public.inference_risk_limits SET cost_since=statement_timestamp() WHERE scope='PLATFORM'`;
          return control`SELECT pg_backend_pid() AS pid FROM public.inference_risk_totals WHERE scope='PLATFORM' FOR UPDATE`;
        });
        await waitForWriter(db, platform!.pid);
        expect(
          await control`SELECT scope FROM public.inference_risk_totals WHERE scope='SUPPLIER' FOR UPDATE NOWAIT`,
        ).toHaveLength(1);
      });
      expect(await pending).toMatchObject({ ok: true });
      expect(
        await db`SELECT scope,pending_atoms::int,booked_atoms::int FROM public.inference_risk_totals ORDER BY scope`,
      ).toEqual([
        { scope: "BILLING_ACCOUNT", pending_atoms: 0, booked_atoms: 50 },
        { scope: "PLATFORM", pending_atoms: 0, booked_atoms: 0 },
        { scope: "SUPPLIER", pending_atoms: 0, booked_atoms: 50 },
      ]);
    } finally {
      await pending;
    }
  }));

for (const zeroCostFirst of [true, false]) {
  test(`property: a direct batch locks the first supplier even if its ${zeroCostFirst ? "cost" : "reservation"} is zero`, () =>
    withLedgerDb(async (db, url) => {
      const { f, id, expiry } = await setup(db);
      const session = createDatabase(url, 4);
      const ledger = createLedgerEngine(session, {
        enableLeases: false,
        batchWindowMs: 10,
        maxBatchSize: 32,
      });
      const pair = [
        { account: f.accountA, channel: f.channelA },
        { account: f.accountB, channel: f.channelB },
      ].sort((a, b) => a.account.id.localeCompare(b.account.id));
      const [first, second] = pair;
      const prepare = () =>
        Promise.all(
          pair.map(async ({ account, channel }, i) => {
            const free = zeroCostFirst === (i === 0);
            const h = await acquireChatHold(ledger, f, id, expiry, {
              supplier_account_id: account.id,
              supplier_channel_id: channel.id,
              supplier_atoms: free ? "100" : "0",
            });
            expect(h.res.ok).toBe(true);
            return makeChatCommit(
              f,
              h.requestId,
              h.attemptId,
              id,
              free ? "0" : "60",
              free ? "0" : "40",
              { channel_id: channel.id },
            );
          }),
        );
      const settle = (items: Awaited<ReturnType<typeof prepare>>) =>
        Promise.all(items.map((input) => ledger.commitTerminal(input)));
      let pending: ReturnType<typeof settle> | undefined;
      try {
        await db`INSERT INTO public.inference_risk_limits(scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
          VALUES ('SUPPLIER',${first!.account.id},'USD','ENFORCE',500,250),('SUPPLIER',${second!.account.id},'USD','ENFORCE',500,250)`;
        const inputs = await prepare();
        await db.begin(async (tx) => {
          const [blocker] =
            await tx`SELECT pg_backend_pid() AS pid FROM public.inference_risk_totals WHERE scope_id=${first!.account.id} FOR UPDATE`;
          pending = settle(inputs);
          await waitForWriter(db, blocker!.pid);
          expect(
            await tx`SELECT scope FROM public.inference_risk_totals WHERE scope_id=${second!.account.id} FOR UPDATE NOWAIT`,
          ).toHaveLength(1);
        });
        const costs = await pending;
        const txns =
          await db`SELECT count(DISTINCT xmin::text)::int AS writers,count(*)::int AS charges FROM public.billing_charges`;
        expect(txns).toEqual([{ writers: 1, charges: 2 }]);
        expect(costs).toMatchObject([
          { ok: true, supplier_cost_atoms: zeroCostFirst ? "0" : "50" },
          { ok: true, supplier_cost_atoms: zeroCostFirst ? "50" : "0" },
        ]);
        expect(
          await db`SELECT pending_atoms::int,booked_atoms::int FROM public.inference_risk_totals ORDER BY scope_id`,
        ).toEqual([
          { pending_atoms: 0, booked_atoms: zeroCostFirst ? 0 : 50 },
          { pending_atoms: 0, booked_atoms: zeroCostFirst ? 50 : 0 },
        ]);
      } finally {
        await Promise.allSettled([pending]);
        await ledger.drain();
        await session.close();
      }
    }));
}

test("property: shadow logging includes every over-limit request and leaves out qualifying requests in a batch", () =>
  withLedgerDb(async (db, url) => {
    const { hold } = await setup(db);
    const items = await Promise.all([39, 49, 29].map((x) => hold(x)));
    expect(items.every((item) => item.res.ok)).toBe(true);
    await db`INSERT INTO public.inference_risk_limits(scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
      VALUES ('PLATFORM','*','USD','SHADOW',500,30)`;
    const target = new URL(url);
    const password = target.searchParams.get("password") ?? decodeURIComponent(target.password);
    target.searchParams.delete("password");
    target.password = "";
    const psql = process.env.PG_TOOLS_DIRECTORY
      ? `${process.env.PG_TOOLS_DIRECTORY}/psql`
      : (Bun.which("psql") ?? ".local/toolchain/pg17/bin/psql");
    const probe = Bun.spawnSync({
      cmd: [
        psql,
        "-X",
        "-w",
        "-v",
        "ON_ERROR_STOP=1",
        "-d",
        target.href,
        "-c",
        `
        BEGIN;
        SET LOCAL client_min_messages='log';
        UPDATE public.billing_holds SET supplier_holds=jsonb_set(supplier_holds,'{0,held_atoms}',
          to_jsonb(((supplier_holds #>> '{0,held_atoms}')::int+1)::text))
        WHERE state='HELD';
        ROLLBACK;
      `,
      ],
      env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) },
      timeout: 5000,
    });
    const output = probe.stderr.toString();
    expect(probe.exitCode, output).toBe(0);
    const notices = [
      ...output.matchAll(
        /Inference risk shadow request (\S+) scope PLATFORM currency USD total 120 request cost (\d+)/g,
      ),
    ].map((m) => [m[1], m[2]]);
    expect(notices.sort()).toEqual(
      [
        [items[0]!.requestId, "40"],
        [items[1]!.requestId, "50"],
      ].sort(),
    );
  }));

function* supplierOutcomes() {
  const prior = ["FAILED", "RELEASE", "SETTLE"] as const;
  for (const first of prior) {
    for (const second of prior) {
      for (const last of ["RELEASE", "SETTLE"] as const) {
        yield [first, second, last] as const;
      }
    }
  }
}

for (const order of [
  [0, 1, 2],
  [2, 1, 0],
] as const) {
  test(`property: three supplier attempts settled in order ${order.join(" → ")} conserve each exposure through every replay`, () =>
    withLedgerDb(async (db) => {
      const { f, id, hold } = await setup(db);
      const suppliers = [
        { account: f.accountA, channel: f.channelA, quote: 61, actual: 19 },
        { account: f.accountB, channel: f.channelB, quote: 73, actual: 37 },
        { account: f.accountC, channel: f.channelC, quote: 97, actual: 71 },
      ] as const;
      const amounts = suppliers.map(() => ({ pending: 0, booked: 0 }));
      for (const [scope, subject] of [
        ["PLATFORM", "*"],
        ["BILLING_ACCOUNT", id],
        ...suppliers.map(({ account }) => ["SUPPLIER", account.id]),
      ]) {
        await db`INSERT INTO public.inference_risk_limits
          (scope,scope_id,currency,mode,max_exposure_atoms,max_request_atoms)
          VALUES (${scope},${subject},'USD','ENFORCE',10000,231)`;
      }

      async function verifyState(context: string) {
        const rows = await db<
          { scope_id: string; pending: number; booked: number }[]
        >`SELECT scope_id, pending_atoms::int AS pending, booked_atoms::int AS booked
          FROM public.inference_risk_totals`;
        const total = {
          pending: amounts.reduce((sum, x) => sum + x.pending, 0),
          booked: amounts.reduce((sum, x) => sum + x.booked, 0),
        };
        expect(
          Object.fromEntries(
            rows.map(({ scope_id, pending, booked }) => [scope_id, { pending, booked }]),
          ),
          context,
        ).toEqual({
          "*": total,
          [id]: total,
          ...Object.fromEntries(amounts.map((amount, i) => [suppliers[i]!.account.id, amount])),
        });
        await assertAuditMatches(db, context);
      }

      for (const outcomes of supplierOutcomes()) {
        const scenario = outcomes.join("/");
        const item = await hold(suppliers[0].quote);
        expect(item.res.ok, scenario).toBe(true);
        const attempts = [item.attemptId, crypto.randomUUID(), crypto.randomUUID()] as const;
        amounts[0]!.pending = suppliers[0].quote;
        await verifyState(`${scenario} initial`);
        for (const [from, to] of [
          [0, 1],
          [1, 2],
        ] as const) {
          const failed = outcomes[from] === "FAILED";
          const next = suppliers[to];
          expect(
            await f.ledger.switchSupplierAttempt({
              request_id: item.requestId,
              failed_attempt_id: attempts[from],
              failed_outcome: failed ? "FAILED" : "UNKNOWN",
              next_attempt_id: attempts[to],
              next_account_id: next.account.id,
              next_channel_id: next.channel.id,
              next_currency: "USD",
              next_supplier_atoms: String(next.quote),
            }),
            scenario,
          ).toMatchObject({ ok: true });
          if (failed) amounts[from]!.pending = 0;
          amounts[to]!.pending = next.quote;
          await verifyState(`${scenario} switch ${to}`);
        }
        expect(await f.ledger.releaseHold(item.requestId, "CUSTOMER"), scenario).toBe(true);
        await verifyState(`${scenario} customer released`);
        for (const i of order) {
          const action = outcomes[i];
          if (action === "FAILED") continue;
          const resolve = () =>
            f.ledger.resolveSupplierAttempt({
              request_id: item.requestId,
              attempt_id: attempts[i],
              ...(action === "SETTLE"
                ? { action, supplier_cost_atoms: String(suppliers[i].actual) }
                : { action }),
              evidence_ref: attempts[i],
              reason: "Supplier receipt",
              actor: "finance",
            });
          expect(await resolve(), scenario).toMatchObject({ ok: true, replayed: false });
          amounts[i]!.pending = 0;
          if (action === "SETTLE") amounts[i]!.booked += suppliers[i].actual;
          await verifyState(`${scenario} resolved ${i}`);
          expect(await resolve(), scenario).toMatchObject({ ok: true, replayed: true });
          await verifyState(`${scenario} replayed ${i}`);
        }
      }
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    }));
}
