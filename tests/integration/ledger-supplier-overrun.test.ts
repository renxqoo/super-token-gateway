import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  createDatabase,
  createLedgerQueries,
  createLedgerEngine,
  type CommitTerminalInput,
} from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type Hold = { requestId: string; attemptId: string };

async function seedHold(f: Fixture, requestId: string = crypto.randomUUID()): Promise<Hold> {
  await f.ledger.creditWallet({
    billing_account_id: f.billingAccount.id,
    currency: "PTS",
    external_ref: "overrun-funding",
    amount_atoms: "1000",
    kind: "CASH",
  });
  const hold = { requestId, attemptId: crypto.randomUUID() };
  expect(
    await f.ledger.acquireHold({
      request_id: hold.requestId,
      attempt_id: hold.attemptId,
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "overrun",
      customer_atoms: "100",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: "USD",
      supplier_atoms: "10",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    }),
  ).toMatchObject({ ok: true });
  return hold;
}

async function leaveSupplierFunds(f: Fixture, amount: number) {
  await f.ledger.adjustSupplierBalance({
    account_id: f.accountA.id,
    currency: "USD",
    external_ref: "limit-supplier-funds",
    delta_atoms: String(amount - 1_000_000),
    reason: "Limit supplier funds for the settlement",
  });
}

function settlement(f: Fixture, hold: Hold, inputTokens: string): CommitTerminalInput {
  return {
    request_id: hold.requestId,
    selected_attempt_id: hold.attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: inputTokens, output_tokens: "0" },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
  };
}

async function readState(db: SQL, f: Fixture) {
  const [row] = await db<{ state: string; epoch: string; charges: number; spent: string }[]>`
    SELECT a.state, e.version::text AS epoch,
      (SELECT count(*)::int FROM public.billing_charges) AS charges,
      (SELECT sum(spent_atoms)::text FROM public.supplier_cells WHERE account_id = a.id) AS spent
    FROM public.upstream_accounts a, public.config_epoch e
    WHERE a.id = ${f.accountA.id} AND e.id = 1
  `;
  return row!;
}

async function blockIsolation(db: SQL) {
  await db.unsafe(`
    CREATE FUNCTION public.test_block_isolation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'isolation blocked by test'; END $$;
    CREATE TRIGGER test_block_isolation BEFORE UPDATE OF state ON public.upstream_accounts
      FOR EACH ROW EXECUTE FUNCTION public.test_block_isolation();
  `);
  return () => db.unsafe(`DROP TRIGGER test_block_isolation ON public.upstream_accounts`);
}

test.each([9, 10, 11, 40])(
  "symptom: a failed isolation write leaves an overrun account active after retry (available 10, cost %i)",
  (cost) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const hold = await seedHold(f);
      await leaveSupplierFunds(f, 10);
      const commit = () => f.ledger.commitTerminal(settlement(f, hold, String(cost * 2)));
      const wallet = () => f.ledger.getWallet(f.billingAccount.id, "PTS");
      const supplier = () => f.ledger.getSupplierBalance(f.accountA.id, "USD");
      const events = () => db`SELECT state,
      (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${hold.requestId} AND kind='billing.settled') AS settled
      FROM public.billing_holds WHERE request_id=${hold.requestId}`;
      const before = await Promise.all([readState(db, f), wallet(), supplier(), events()]);
      const unblock = await blockIsolation(db);
      try {
        if (cost > 10) {
          await expect(commit()).rejects.toMatchObject({
            errno: "P0001",
            message: "isolation blocked by test",
          });
          expect(await Promise.all([readState(db, f), wallet(), supplier(), events()])).toEqual(
            before,
          );
        } else {
          expect(await commit()).toMatchObject({
            ok: true,
            replayed: false,
            supplier_cost_atoms: String(cost),
          });
        }
      } finally {
        await unblock();
      }
      expect(await commit()).toMatchObject({
        ok: true,
        replayed: cost <= 10,
        supplier_cost_atoms: String(cost),
      });
      expect(await commit()).toMatchObject({
        ok: true,
        replayed: true,
        supplier_cost_atoms: String(cost),
      });
      expect(await readState(db, f)).toMatchObject({
        state: cost > 10 ? "RECONCILE_REQUIRED" : "ACTIVE",
        charges: 1,
        spent: String(cost),
      });
      expect(await events()).toEqual([{ state: "SETTLED", settled: 1 }]);
      expect(await wallet()).toMatchObject({ reserved_atoms: "0", spent_atoms: String(cost * 2) });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each([
  { supplierFunds: 10, cost: 11, input: 20, output: 9 },
  { supplierFunds: 10, cost: 40, input: 71, output: 9 },
  { supplierFunds: 21, cost: 22, input: 30, output: 12 },
])(
  "symptom: a manual settlement costing $cost with $supplierFunds funded commits when writing supplier isolation fails",
  ({ supplierFunds, cost, input, output }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const hold = await seedHold(f);
      expect(await f.ledger.markUnknown(hold.requestId)).toBe(true);
      const resolve = () =>
        f.ledger.resolveRequest({
          request_id: hold.requestId,
          action: "SETTLE",
          billing_price_id: f.flatBillingPrice.id,
          supplier_cost_version_id: f.costPrice.id,
          usage: { input_tokens: String(input), output_tokens: String(output) },
          supplier_cost_atoms: String(cost),
          reason: "verified",
          actor: "test",
        });
      const wallet = () => f.ledger.getWallet(f.billingAccount.id, "PTS");
      const supplier = () => f.ledger.getSupplierBalance(f.accountA.id, "USD");
      const audit = async () => {
        const [row] = await db`SELECT state,
        (SELECT count(*)::int FROM public.billing_resolutions WHERE request_id=${hold.requestId}) AS resolutions,
        (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${hold.requestId} AND kind='billing.settled') AS events
        FROM public.billing_holds WHERE request_id=${hold.requestId}`;
        return row;
      };
      await leaveSupplierFunds(f, supplierFunds);
      const before = await readState(db, f);
      const walletBefore = await wallet();
      const supplierBefore = await supplier();
      const unblock = await blockIsolation(db);
      try {
        await expect(resolve()).rejects.toMatchObject({
          errno: "P0001",
          message: "isolation blocked by test",
        });
        expect(await readState(db, f)).toEqual(before);
        expect(await wallet()).toEqual(walletBefore);
        expect(await supplier()).toEqual(supplierBefore);
        expect(await audit()).toEqual({ state: "UNKNOWN", resolutions: 0, events: 0 });
      } finally {
        await unblock();
      }
      const decisions = await Promise.all([resolve(), resolve(), resolve()]);
      expect(decisions.map(({ replayed }) => replayed).sort()).toEqual([false, true, true]);
      expect(decisions.map(({ state }) => state)).toEqual(Array(3).fill("UNKNOWN_RESOLVED"));
      expect(await readState(db, f)).toEqual({
        epoch: String(BigInt(before.epoch) + 1n),
        state: "RECONCILE_REQUIRED",
        charges: 1,
        spent: String(cost),
      });
      expect(await wallet()).toMatchObject({
        reserved_atoms: "0",
        spent_atoms: String(input + output),
      });
      expect(await supplier()).toMatchObject({ reserved_atoms: "0", spent_atoms: String(cost) });
      expect(await audit()).toEqual({ state: "SETTLED", resolutions: 1, events: 1 });
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    }),
);

test("symptom: a funded supplier account rejects a different channel after one attempt exceeds its hold", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const hold = await seedHold(f);
    const sibling = await f.catalog.upsertChannel({
      account_id: f.accountA.id,
      name: "sibling-channel",
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: "https://sibling.invalid/v1",
      secret_ciphertext: "enc-sibling",
      rpm: 100,
      concurrency: 10,
    });
    const finalize = () => f.ledger.commitTerminal(settlement(f, hold, "80"));
    expect(await finalize()).toMatchObject({ ok: true, supplier_cost_atoms: "40" });
    expect(await finalize()).toMatchObject({ ok: true, supplier_cost_atoms: "40" });
    expect(
      await f.ledger.acquireHold({
        request_id: crypto.randomUUID(),
        attempt_id: crypto.randomUUID(),
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "sibling-channel",
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: sibling.id,
        supplier_currency: "USD",
        supplier_atoms: "10",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      }),
    ).toMatchObject({ ok: true });
    expect(await readState(db, f)).toMatchObject({ state: "ACTIVE", charges: 1, spent: "40" });
    const cases = await f.ledger.listReconciliationCases(10, 0);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      request_id: hold.requestId,
      state: "SETTLED",
      supplier_holds: [
        {
          attempt_id: hold.attemptId,
          state: "SETTLED",
          overrun: { state: "PENDING", supplier_cost_atoms: "40", excess_atoms: "30" },
        },
      ],
    });
    const confirm = {
      request_id: hold.requestId,
      attempt_id: hold.attemptId,
      action: "CONFIRM_OVERRUN",
      supplier_cost_atoms: "40",
      evidence_ref: "supplier-bill-1",
      reason: "Matches supplier statement",
      actor: "test",
    } as const;
    expect(await f.ledger.resolveSupplierAttempt(confirm)).toMatchObject({
      ok: true,
      replayed: false,
    });
    expect(await f.ledger.resolveSupplierAttempt(confirm)).toMatchObject({
      ok: true,
      replayed: true,
    });
    await expect(
      f.ledger.adjustSupplierBalance({
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: `supplier-overrun:${hold.requestId}:${hold.attemptId}`,
        delta_atoms: "5",
        reason: "A second operator cannot alter a confirmed attempt",
      }),
    ).rejects.toMatchObject({ code: "adjustment_conflict" });
    expect(await f.ledger.listReconciliationCases(10, 0)).toHaveLength(0);
    expect(await readState(db, f)).toMatchObject({ state: "ACTIVE", charges: 1, spent: "40" });
  }));

test("symptom: a locally short supplier cell isolates an account whose other cells can cover it", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await leaveSupplierFunds(f, 160);
    expect(await f.ledger.rebalanceSupplierCells(f.accountA.id, "USD")).toBe(true);
    const hold = await seedHold(f);
    expect(await f.ledger.commitTerminal(settlement(f, hold, "80"))).toMatchObject({
      ok: true,
      supplier_cost_atoms: "40",
    });
    expect(await readState(db, f)).toMatchObject({ state: "ACTIVE", charges: 1, spent: "40" });
    const [coverage] =
      await db`SELECT count(*) FILTER (WHERE balance_atoms < reserved_atoms)::int AS short,
      sum(balance_atoms)::text AS balance FROM public.supplier_cells WHERE account_id = ${f.accountA.id}::uuid`;
    expect(coverage).toEqual({ short: 0, balance: "120" });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each([{ name: "recharge" }, { name: "adjustment" }])(
  "symptom: an isolated supplier account cannot resume after its exact funding gap is covered by $name",
  ({ name }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const hold = await seedHold(f);
      await leaveSupplierFunds(f, 10);
      expect(await f.ledger.commitTerminal(settlement(f, hold, "80"))).toMatchObject({ ok: true });
      expect((await readState(db, f)).state).toBe("RECONCILE_REQUIRED");
      const resume = () =>
        f.catalog.upsertUpstreamAccount({
          id: f.accountA.id,
          name: f.accountA.name,
          state: "ACTIVE",
          expected_state: "RECONCILE_REQUIRED",
        });
      await expect(resume()).rejects.toMatchObject({ code: "reconcile_required_conflict" });
      const funding = {
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: "cover-shortfall",
      };
      if (name === "recharge") await f.ledger.rechargeSupplier({ ...funding, amount_atoms: "30" });
      else
        await f.ledger.adjustSupplierBalance({
          ...funding,
          delta_atoms: "30",
          reason: "Verified supplier cost difference",
        });
      expect(await resume()).toMatchObject({ state: "ACTIVE" });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each([{ role: "data" }, { role: "worker" }])(
  "symptom: the production $role role cannot commit an overrun with a genuine supplier funding gap",
  ({ role }) =>
    withLedgerDb(async (db, dbUrl) => {
      const f = await seedFixture(db);
      const hold = await seedHold(f);
      const roles = await Bun.file(
        new URL("../../infra/postgres/roles.sql", import.meta.url),
      ).text();
      const admin = await db.reserve();
      try {
        await admin.unsafe(
          roles.replace(/^\\set .*$/gm, "").replace(/^SELECT format\(.*\\gexec$/gm, ""),
        );
      } finally {
        admin.release();
      }
      const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
      const name = `supplier_overrun_${suffix}`;
      const password = `pw_${suffix}`;
      await db.unsafe(`CREATE ROLE ${name} LOGIN PASSWORD '${password}' IN ROLE stg_${role}`);
      const url = new URL(dbUrl);
      url.username = name;
      url.password = password;
      const restricted = createDatabase(url.toString(), 4);
      const ledger = createLedgerEngine(restricted, { batchWindowMs: 2 });
      try {
        const before = await readState(db, f);
        if (role === "data") {
          const [covered] = await restricted<{ epoch: number | null }[]>`
          SELECT public.isolate_underfunded_supplier_accounts(ARRAY[${f.accountA.id}::uuid], ARRAY['USD']) AS epoch
        `;
          expect(covered?.epoch).toBeNull();
          await expect(
            restricted`UPDATE public.config_epoch SET version = version + 1`,
          ).rejects.toMatchObject({ errno: "42501" });
        }
        await leaveSupplierFunds(f, 10);
        if (role === "data") {
          expect(await ledger.commitTerminal(settlement(f, hold, "80"))).toMatchObject({
            ok: true,
          });
        } else {
          const provider = `vendor-${hold.attemptId}`;
          expect(
            await f.ledger.markUnknown(hold.requestId, new Map([[hold.attemptId, provider]])),
          ).toBe(true);
          expect(
            await f.ledger.submitReconciliationReceipt({
              request_id: hold.requestId,
              attempt_id: hold.attemptId,
              provider_request_id: provider,
              account_id: f.accountA.id,
              channel_id: f.channelA.id,
              currency: "USD",
              evidence_ref: "supplier-statement",
              actor: "finance-test",
              verdict: "FINAL",
              supplier_cost_atoms: "40",
            }),
          ).toMatchObject({ status: "accepted" });
          expect(await ledger.processReconciliation(1)).toEqual({ receipts: 1, waivers: 0 });
        }
        const after = await readState(db, f);
        expect(after).toMatchObject({ state: "RECONCILE_REQUIRED", spent: "40" });
        expect(BigInt(after.epoch) - BigInt(before.epoch)).toBe(1n);
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      } finally {
        await ledger.drain();
        await restricted.close({ timeout: 1 });
        await db.unsafe(`DROP ROLE ${name}`);
      }
    }),
);

test.each([
  { confirmed: "0", firstDelta: "27", finalDelta: "13" },
  { confirmed: "35", firstDelta: "12", finalDelta: "-7" },
  { confirmed: "39", firstDelta: "-2", finalDelta: "3" },
  { confirmed: "41", firstDelta: "5", finalDelta: "-6" },
  { confirmed: "61", firstDelta: "-11", finalDelta: "-10" },
])(
  "symptom: overrun review accepts a partial or replayed adjustment for a $confirmed atom supplier statement",
  ({ confirmed, firstDelta, finalDelta }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const hold = await seedHold(f);
      expect(await f.ledger.commitTerminal(settlement(f, hold, "80"))).toMatchObject({
        ok: true,
        supplier_cost_atoms: "40",
      });
      const confirm = () =>
        f.ledger.resolveSupplierAttempt({
          request_id: hold.requestId,
          attempt_id: hold.attemptId,
          action: "CONFIRM_OVERRUN",
          supplier_cost_atoms: confirmed,
          evidence_ref: "supplier-bill-2",
          reason: "Supplier statement differs from the recorded cost",
          actor: "test",
        });
      const reference = `supplier-overrun:${hold.requestId}:${hold.attemptId}`;
      const adjust = (external_ref: string, delta_atoms: string) =>
        f.ledger.adjustSupplierBalance({
          account_id: f.accountA.id,
          currency: "USD",
          external_ref,
          delta_atoms,
          reason: "Supplier bill correction",
        });
      expect(await confirm()).toEqual({ ok: false, code: "supplier_attempt_conflict" });
      expect(await adjust(reference, firstDelta)).toMatchObject({ replayed: false });
      expect(await adjust(reference, firstDelta)).toMatchObject({ replayed: true });
      expect(await confirm()).toEqual({ ok: false, code: "supplier_attempt_conflict" });
      expect(await f.ledger.listReconciliationCases(10, 0)).toHaveLength(1);

      expect(await adjust(`${reference}:1`, finalDelta)).toMatchObject({ replayed: false });
      expect(await confirm()).toMatchObject({ ok: true, replayed: false });
      expect(await adjust(`${reference}:1`, finalDelta)).toMatchObject({ replayed: true });
      expect(await confirm()).toMatchObject({ ok: true, replayed: true });
      await expect(adjust(`${reference}:2`, "-1")).rejects.toMatchObject({
        code: "adjustment_conflict",
      });
      expect(await f.ledger.listReconciliationCases(10, 0)).toHaveLength(0);
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        balance_atoms: String(1_000_000n - BigInt(confirmed)),
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test.each([
  { name: "above the hold with covered funds", tokens: "80", state: "ACTIVE", epochs: 0n },
  { name: "equal to the hold", tokens: "20", state: "ACTIVE", epochs: 0n },
])(
  "symptom: a covered supplier account is isolated when the supplier cost is $name",
  ({ tokens, state, epochs }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const hold = await seedHold(f);
      const before = await readState(db, f);
      expect(await f.ledger.commitTerminal(settlement(f, hold, tokens))).toMatchObject({
        ok: true,
      });
      const after = await readState(db, f);
      expect(after.state).toBe(state);
      expect(BigInt(after.epoch) - BigInt(before.epoch)).toBe(epochs);
    }),
);

test("property: isolating an overrun account never holds a supplier cell while waiting for the account", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const hold = await seedHold(f);
    await leaveSupplierFunds(f, 10);
    const shared = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const admission = db.begin(async (tx) => {
      await tx`SELECT id FROM public.upstream_accounts WHERE id = ${f.accountA.id} FOR SHARE`;
      shared.resolve();
      await proceed.promise;
      await tx`SET LOCAL lock_timeout = '500ms'`;
      return tx`
        SELECT cell FROM public.supplier_cells WHERE account_id = ${f.accountA.id}
        ORDER BY cell FOR NO KEY UPDATE
      `;
    });
    let settled: Promise<unknown> | undefined;
    try {
      await shared.promise;
      settled = f.ledger.commitTerminal(settlement(f, hold, "80"));
      let blocked = false;
      while (!blocked) {
        const [row] = await db<{ blocked: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
          ) AS blocked
        `;
        blocked = row!.blocked;
      }
      proceed.resolve();
      expect((await admission).length).toBeGreaterThan(0);
      expect(await settled).toMatchObject({ ok: true });
      expect((await readState(db, f)).state).toBe("RECONCILE_REQUIRED");
    } finally {
      proceed.resolve();
      await Promise.allSettled([admission, settled]);
    }
  }));

test.each([
  { selected: 35, separate: 43 },
  { selected: 49, separate: 0 },
])(
  "symptom: financial reports ignore reviewed costs of $selected and $separate for retries on the same channel",
  ({ selected, separate }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const q = createLedgerQueries(db);
      const from = new Date(Date.now() - 1000);
      const hold = await seedHold(f, Bun.randomUUIDv7());
      const next = { ...hold, attemptId: crypto.randomUUID() };
      await f.catalog.createFxRateVersion({
        base_currency: "USD",
        quote_currency: "PTS",
        effective_from: from.toISOString(),
        rate_numerator: "3",
        rate_denominator: "2",
      });
      expect(
        await f.ledger.switchSupplierAttempt({
          request_id: hold.requestId,
          failed_attempt_id: hold.attemptId,
          failed_outcome: "UNKNOWN",
          next_attempt_id: next.attemptId,
          next_account_id: f.accountA.id,
          next_channel_id: f.channelA.id,
          next_currency: "USD",
          next_supplier_atoms: "10",
          next_supplier_cost_version_id: f.costPrice.id,
        }),
      ).toMatchObject({ ok: true });
      expect(await f.ledger.commitTerminal(settlement(f, next, "80"))).toMatchObject({
        ok: true,
        supplier_cost_atoms: "40",
      });
      const resolve = {
        request_id: hold.requestId,
        attempt_id: hold.attemptId,
        action: "SETTLE" as const,
        supplier_cost_atoms: "30",
        evidence_ref: "statement",
        actor: "finance",
        reason: "Vendor charge",
      };
      expect(await f.ledger.resolveSupplierAttempt(resolve)).toMatchObject({ ok: true });
      async function checkCosts(a: number, b: number) {
        const report = await q.getFinanceSummary({ billing_account_id: f.billingAccount.id });
        const converted = Math.ceil((3 * a) / 2) + Math.ceil((3 * b) / 2);
        for (const rows of [
          report.by_currency,
          report.by_model,
          report.by_channel,
          report.by_billing_account,
        ])
          expect(rows).toMatchObject([
            {
              charge_count: 1,
              supplier_cost_atoms: String(converted),
              gross_margin_atoms: String(80 - converted),
            },
          ]);
        const routing = await q.getRoutingCostReport({
          model: "gpt-4o",
          from,
          to: new Date(Date.now() + 1000),
        });
        expect(routing.currencies).toMatchObject([
          { currency: "USD", supplier_cost_atoms: String(a + b) },
        ]);
      }
      for (const [attemptId, original, confirmed] of [
        [next.attemptId, 40, selected],
        [hold.attemptId, 30, separate],
      ] as const) {
        await f.ledger.adjustSupplierBalance({
          account_id: f.accountA.id,
          currency: "USD",
          delta_atoms: String(original - confirmed),
          external_ref: `supplier-overrun:${hold.requestId}:${attemptId}`,
          reason: "Statement correction",
        });
      }
      await checkCosts(40, 30);
      const confirm = (attemptId: string, cost: number) =>
        f.ledger.resolveSupplierAttempt({
          ...resolve,
          attempt_id: attemptId,
          action: "CONFIRM_OVERRUN",
          supplier_cost_atoms: String(cost),
        });
      expect(await confirm(next.attemptId, selected)).toMatchObject({ ok: true, replayed: false });
      await checkCosts(selected, 30);
      expect(await confirm(hold.attemptId, separate)).toMatchObject({ ok: true, replayed: false });
      expect(await confirm(hold.attemptId, separate)).toMatchObject({ ok: true, replayed: true });
      await checkCosts(selected, separate);
      expect((await q.getRequestBilling(hold.requestId)).charge).toMatchObject({
        supplierCostAtoms: "40",
      });
    }),
);

test.each(["RELEASE", "SETTLE"] as const)(
  "symptom: %s cannot find a supplier attempt supplied as an uppercase UUID",
  (action) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { requestId, attemptId } = await seedHold(f);
      expect(await f.ledger.markUnknown(requestId)).toBe(true);
      const input = {
        request_id: requestId,
        attempt_id: attemptId.toUpperCase(),
        action,
        supplier_cost_atoms: "2",
        evidence_ref: "case",
        actor: "finance",
        reason: "Vendor statement",
      };
      expect(await f.ledger.resolveSupplierAttempt(input)).toMatchObject({
        ok: true,
        replayed: false,
      });
      expect(
        await f.ledger.resolveSupplierAttempt({ ...input, attempt_id: attemptId }),
      ).toMatchObject({ ok: true, replayed: true });
    }),
);

test.each(["request_id", "attempt_id", "account_id", "channel_id"] as const)(
  "symptom: changing UUID case for %s rejects a matching supplier statement or moves it to review",
  (field) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { requestId, attemptId } = await seedHold(f);
      const provider = "Invoice-Ref-X";
      expect(await f.ledger.markUnknown(requestId, new Map([[attemptId, provider]]))).toBe(true);
      const receipt = {
        request_id: requestId,
        attempt_id: attemptId,
        account_id: f.accountA.id,
        channel_id: f.channelA.id,
        currency: "USD",
        provider_request_id: provider,
        evidence_ref: "Invoice-Evidence",
        verdict: "FINAL" as const,
        supplier_cost_atoms: "12",
        actor: "finance",
      };
      expect(
        await f.ledger.submitReconciliationReceipt({
          ...receipt,
          provider_request_id: provider.toLowerCase(),
        }),
      ).toMatchObject({ status: "identity_conflict" });
      expect(await f.ledger.submitReconciliationReceipt(receipt)).toMatchObject({
        status: "accepted",
      });
      const retry = { ...receipt, [field]: receipt[field].toUpperCase() };
      expect(await f.ledger.submitReconciliationReceipt(retry)).toEqual({
        status: "replayed",
        state: "PENDING",
      });
      expect(await f.ledger.processReconciliation(10)).toMatchObject({ receipts: 1 });
      expect(await f.ledger.submitReconciliationReceipt(retry)).toEqual({
        status: "replayed",
        state: "APPLIED",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        spent_atoms: "12",
        reserved_atoms: "0",
      });
    }),
);
