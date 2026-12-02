import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { createDatabase, createLedgerEngine, type CommitTerminalInput } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type Hold = { requestId: string; attemptId: string };

async function seedHold(f: Fixture): Promise<Hold> {
  await f.ledger.creditWallet({
    billing_account_id: f.billingAccount.id,
    currency: "PTS",
    external_ref: "overrun-funding",
    amount_atoms: "1000",
    kind: "CASH",
  });
  const hold = { requestId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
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

test("symptom: a failed isolation write leaves an overrun account active after the settlement is retried", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const hold = await seedHold(f);
    await leaveSupplierFunds(f, 10);
    const unblock = await blockIsolation(db);
    await f.ledger.commitTerminal(settlement(f, hold, "80")).catch(() => undefined);
    expect(await readState(db, f)).toMatchObject({ state: "ACTIVE", charges: 0, spent: "0" });

    await unblock();
    expect(await f.ledger.commitTerminal(settlement(f, hold, "80"))).toMatchObject({
      ok: true,
      supplier_cost_atoms: "40",
    });
    expect(await readState(db, f)).toMatchObject({
      state: "RECONCILE_REQUIRED",
      charges: 1,
      spent: "40",
    });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test("symptom: a manual settlement commits funds when isolating the overrun account fails", () =>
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
        usage: { input_tokens: "80", output_tokens: "0" },
        supplier_cost_atoms: "40",
        reason: "verified",
        actor: "test",
      });
    await leaveSupplierFunds(f, 10);
    const unblock = await blockIsolation(db);
    await resolve().catch(() => undefined);
    expect(await readState(db, f)).toMatchObject({ state: "ACTIVE", charges: 0, spent: "0" });

    await unblock();
    await resolve();
    expect(await readState(db, f)).toMatchObject({
      state: "RECONCILE_REQUIRED",
      charges: 1,
      spent: "40",
    });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test("symptom: a funded supplier account rejects a different channel after one attempt exceeds its hold", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const hold = await seedHold(f);
    const sibling = await f.catalog.upsertChannel({
      account_id: f.accountA.id,
      name: "sibling-channel",
      kind: "openai",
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

test("symptom: an overrun review can close with an unmatched supplier statement", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const hold = await seedHold(f);
    expect(await f.ledger.commitTerminal(settlement(f, hold, "80"))).toMatchObject({ ok: true });
    const confirm = () =>
      f.ledger.resolveSupplierAttempt({
        request_id: hold.requestId,
        attempt_id: hold.attemptId,
        action: "CONFIRM_OVERRUN",
        supplier_cost_atoms: "35",
        evidence_ref: "supplier-bill-2",
        reason: "Supplier statement differs by five atoms",
        actor: "test",
      });
    expect(await confirm()).toEqual({ ok: false, code: "supplier_attempt_conflict" });
    const adjustment = {
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: `supplier-overrun:${hold.requestId}:${hold.attemptId}`,
      delta_atoms: "12",
      reason: "Supplier bill correction",
    };
    expect(await f.ledger.adjustSupplierBalance(adjustment)).toMatchObject({ replayed: false });
    expect(await confirm()).toEqual({ ok: false, code: "supplier_attempt_conflict" });
    const reversal = {
      ...adjustment,
      delta_atoms: "-7",
      external_ref: `${adjustment.external_ref}:1`,
    };
    expect(await f.ledger.adjustSupplierBalance(reversal)).toMatchObject({ replayed: false });
    expect(await confirm()).toMatchObject({ ok: true, replayed: false });
    expect(await f.ledger.adjustSupplierBalance(reversal)).toMatchObject({ replayed: true });
    expect(await f.ledger.listReconciliationCases(10, 0)).toHaveLength(0);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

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
