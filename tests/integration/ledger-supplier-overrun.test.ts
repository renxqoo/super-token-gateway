import { expect, test } from "bun:test";
import type { SQL } from "bun";
import type { CommitTerminalInput } from "@gateway/ledger";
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

test.each([
  { name: "above the hold", tokens: "80", state: "RECONCILE_REQUIRED", epochs: 1n },
  { name: "equal to the hold", tokens: "20", state: "ACTIVE", epochs: 0n },
])(
  "symptom: gateways keep routing to an isolated account when the supplier cost is $name",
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
