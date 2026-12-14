import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { acquireChatHold, makeChatCommit, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

async function setup(db: SQL, currency = "USD") {
  const f = await seedFixture(db);
  const account = (unit = currency) =>
    f.catalog.upsertBillingAccount({
      name: crypto.randomUUID(),
      currency: unit,
      rpm: 100,
      tpm: 10000,
      concurrency: 10,
    });
  const source = await account();
  const target = await account();
  const input = {
    actor_id: crypto.randomUUID(),
    source_user_id: crypto.randomUUID(),
    target_user_id: crypto.randomUUID(),
    source_account_id: source.id,
    target_account_id: target.id,
    currency,
    amount_atoms: "200",
    external_ref: crypto.randomUUID(),
    reason: "Consolidate prepaid funds",
  };
  const credit = (amount_atoms: string, kind: "CASH" | "GRANT" = "CASH") =>
    f.ledger.creditWallet({
      billing_account_id: source.id,
      currency,
      amount_atoms,
      kind,
      external_ref:
        currency === "POINTS" && kind === "CASH"
          ? "points-order:" + crypto.randomUUID()
          : crypto.randomUUID(),
    });
  return { ...f, account, input, credit };
}

test("concurrent identical transfers debit multiple cash lots once and link both wallets in one journal", () =>
  withLedgerDb(async (db) => {
    const { input, credit, ledger } = await setup(db);
    await ledger.configureWalletCredit({
      billing_account_id: input.source_account_id,
      currency: "USD",
      credit_limit_atoms: "1000",
      expected_version: "0",
    });
    await credit("500", "GRANT");
    await credit("150");
    await credit("60");
    expect(await ledger.getTransferBalance(input.source_account_id, "USD")).toMatchObject({
      transferable_atoms: "210",
      available_atoms: "710",
    });
    type Receipt = Awaited<ReturnType<typeof ledger.transferWallet>>;
    const pending: Promise<Receipt>[] = [];
    try {
      await db.begin(async (tx) => {
        await tx`SELECT id FROM wallets WHERE billing_account_id=${input.source_account_id} FOR UPDATE`;
        pending.push(ledger.transferWallet(input), ledger.transferWallet(input));
        const deadline = performance.now() + 3000;
        for (;;) {
          const [blocked] = await db`SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`;
          if (blocked?.waiting === 2) break;
          if (performance.now() >= deadline)
            throw new Error("Both transfers must overlap while the wallet is locked");
          await Bun.sleep(10);
        }
      });
    } finally {
      await Promise.allSettled(pending);
    }
    const [first, second] = await Promise.all([pending[0]!, pending[1]!]);
    expect(first.id).toBe(second.id);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(first).toMatchObject({
      source_before_atoms: "710",
      source_after_atoms: "510",
      target_before_atoms: "0",
      target_after_atoms: "200",
    });
    expect(await ledger.getTransferBalance(input.source_account_id, "USD")).toMatchObject({
      transferable_atoms: "10",
    });
    expect(await ledger.getTransferBalance(input.target_account_id, "USD")).toMatchObject({
      transferable_atoms: "200",
    });
    const lines =
      await db`SELECT w.billing_account_id,sum(e.atoms)::text AS amount FROM ledger_entries e JOIN wallets w ON e.entity_id=w.id WHERE journal_id=${first.id} AND e.kind='TRANSFER' GROUP BY w.billing_account_id ORDER BY sum(e.atoms)`;
    expect([...lines]).toEqual([
      { billing_account_id: input.source_account_id, amount: "-200" },
      { billing_account_id: input.target_account_id, amount: "200" },
    ]);
    await expect(ledger.transferWallet({ ...input, amount_atoms: "1" })).rejects.toMatchObject({
      code: "idempotency_conflict",
    });
    await expect(
      ledger.transferWallet({ ...input, amount_atoms: "11", external_ref: crypto.randomUUID() }),
    ).rejects.toMatchObject({ code: "insufficient_balance" });
    expect((await ledger.auditConservation()).ok).toBe(true);
  }));

test("two same-currency accounts of the same user cannot transfer funds to each other", () =>
  withLedgerDb(async (db) => {
    const { input, credit, ledger } = await setup(db);
    await credit("200");
    await expect(
      ledger.transferWallet({ ...input, target_user_id: input.source_user_id.toUpperCase() }),
    ).rejects.toMatchObject({ code: "validation_error" });
    expect((await ledger.listWalletTransfers({ limit: 1, offset: 0 })).items).toHaveLength(0);
    expect(await ledger.transferWallet(input)).toMatchObject({
      source_after_atoms: "0",
      target_after_atoms: "200",
    });
  }));

test("a failure writing the receipt rolls back both wallet changes and the journal before retry", () =>
  withLedgerDb(async (db) => {
    const { input, credit, ledger } = await setup(db);
    await credit("200");
    await db`ALTER TABLE wallet_transfers ADD CONSTRAINT reject_receipt CHECK (false)`;
    await expect(ledger.transferWallet(input)).rejects.toMatchObject({ errno: "23514" });
    expect(
      (await ledger.getTransferBalance(input.source_account_id, "USD")).transferable_atoms,
    ).toBe("200");
    expect(
      (await ledger.getTransferBalance(input.target_account_id, "USD")).transferable_atoms,
    ).toBe("0");
    expect(await db`SELECT 1 FROM ledger_entries WHERE kind='TRANSFER'`).toHaveLength(0);
    await db`ALTER TABLE wallet_transfers DROP CONSTRAINT reject_receipt`;
    expect(await ledger.transferWallet(input)).toMatchObject({
      replayed: false,
      source_after_atoms: "0",
    });
    expect((await ledger.auditConservation()).ok).toBe(true);
  }));

test("frozen and cross-currency destinations cannot receive even fully funded transfers", () =>
  withLedgerDb(async (db) => {
    const { input, credit, ledger, account } = await setup(db);
    await credit("200");
    const other = await account("CNY");
    await expect(
      ledger.transferWallet({ ...input, target_account_id: other.id }),
    ).rejects.toMatchObject({ code: "invalid_billing_unit" });
    const freeze = {
      billing_account_id: input.target_account_id,
      currency: "USD",
      reason: "Review",
    };
    await ledger.setWalletFreeze({ ...freeze, frozen: true });
    await expect(ledger.transferWallet(input)).rejects.toMatchObject({ code: "wallet_frozen" });
    await ledger.setWalletFreeze({ ...freeze, frozen: false });
    expect(await ledger.transferWallet(input)).toMatchObject({ target_after_atoms: "200" });
  }));

test("paid points remain attributable to the order after onward transfer and spend, gifts and holds stay put", () =>
  withLedgerDb(async (db) => {
    const f = await setup(db, "POINTS");
    const { input, credit, ledger, account } = f;
    const paid = await credit("300");
    await credit("500", "GRANT");
    expect(
      (await ledger.getTransferBalance(input.source_account_id, "POINTS")).transferable_atoms,
    ).toBe("300");
    await ledger.transferWallet(input);
    const third = await account();
    await ledger.transferWallet({
      ...input,
      external_ref: crypto.randomUUID(),
      source_account_id: input.target_account_id,
      target_account_id: third.id,
    });
    const price = await f.catalog.createPriceVersion({
      side: "CUSTOMER",
      currency: "POINTS",
      basis: "PROVIDER_USAGE",
      rates: f.flatBillingPrice.rates,
    });
    const { res, requestId, attemptId } = await acquireChatHold(
      ledger,
      f,
      third.id,
      new Date(Date.now() + 60000).toISOString(),
      {
        currency: "POINTS",
        customer_price_version_id: price.id,
        supplier_cost_version_id: f.costPrice.id,
      },
    );
    expect(res).toMatchObject({ ok: true, held_atoms: "200" });
    expect((await ledger.getTransferBalance(third.id, "POINTS")).transferable_atoms).toBe("0");
    await expect(
      ledger.transferWallet({
        ...input,
        external_ref: crypto.randomUUID(),
        source_account_id: third.id,
      }),
    ).rejects.toMatchObject({ code: "insufficient_balance" });
    expect(
      await ledger.commitTerminal(
        makeChatCommit(f, requestId, attemptId, third.id, "100", "0", {
          billing_price_id: price.id,
          billing_pricing: { currency: "POINTS", rates: price.rates },
        }),
      ),
    ).toMatchObject({ ok: true, customer_atoms: "100" });
    const lots = await ledger.getLots([paid.lot_id]);
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({
      available_atoms: "100",
      spent_atoms: "0",
      transferred_spent_atoms: "100",
    });
    expect((await ledger.auditConservation()).ok).toBe(true);
  }));

test("symptom: disabled billing accounts still show transferable funds until submission", () =>
  withLedgerDb(async (db) => {
    const { input, credit, ledger } = await setup(db);
    await credit("200");
    const preview = () => ledger.getTransferBalance(input.source_account_id, "USD");
    expect(await preview()).toMatchObject({ transferable_atoms: "200", blocked: null });
    await db`UPDATE public.billing_accounts SET enabled=false WHERE id=${input.source_account_id}`;
    await expect(preview()).rejects.toMatchObject({ code: "account_disabled" });
  }));

test("symptom: a transfer at the 16,384-lot limit times out while checking the balanced journal", () =>
  withLedgerDb(async (db) => {
    const { input, ledger } = await setup(db);
    await db.begin(async (tx) => {
      const [wallet] =
        await tx`UPDATE wallets SET available_atoms=16385 WHERE billing_account_id=${input.source_account_id} RETURNING id`;
      await tx`
        WITH issued AS (
          INSERT INTO wallet_lots(id,wallet_id,external_ref,kind,issued_atoms,available_atoms)
          SELECT gen_random_uuid(),${wallet!.id},'legacy-credit:'||i,'CASH',1,1 FROM generate_series(1,16385) i
          RETURNING id,wallet_id,external_ref
        ), journals AS MATERIALIZED (
          SELECT gen_random_uuid() AS journal_id,* FROM issued
        )
        INSERT INTO ledger_entries(journal_id,ordinal,side,entity_id,reference,kind,currency,account,atoms)
        SELECT journal_id,ordinal,'CUSTOMER',wallet_id,external_ref,'CREDIT','USD',
          CASE ordinal WHEN 0 THEN 'lot:'||id||':available' ELSE 'system:funding' END,1-2*ordinal
        FROM journals CROSS JOIN generate_series(0,1) ordinal
      `;
    });
    expect(await ledger.getTransferBalance(input.source_account_id, "USD")).toMatchObject({
      available_atoms: "16385",
      transferable_atoms: "16384",
    });
    await expect(ledger.transferWallet({ ...input, amount_atoms: "16385" })).rejects.toMatchObject({
      code: "insufficient_balance",
    });
    const transfer = await ledger.transferWallet({ ...input, amount_atoms: "16384" });
    expect(transfer).toMatchObject({ source_after_atoms: "1", target_after_atoms: "16384" });
    const [journal] =
      await db`SELECT count(*)::int AS lines,sum(atoms)::text AS net FROM ledger_entries WHERE journal_id=${transfer.id}`;
    expect(journal).toMatchObject({ lines: 32768, net: "0" });
    expect(await ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test("symptom: offsetting transfer errors pass a journal-wide balance check despite mismatched lot pairs", () =>
  withLedgerDb(async (db) => {
    const from = crypto.randomUUID();
    const to = crypto.randomUUID();
    const insert = (values: number[]) =>
      db.begin(async (tx) => {
        const journal = crypto.randomUUID();
        await tx`
        INSERT INTO ledger_entries(journal_id,ordinal,side,entity_id,reference,kind,currency,account,atoms)
        SELECT ${journal},n-1,'CUSTOMER',CASE WHEN n%2=1 THEN ${from}::uuid ELSE ${to}::uuid END,
          ${"transfer:" + journal},'TRANSFER','USD','lot:'||gen_random_uuid()||':available',amount
        FROM unnest(${values}::numeric[]) WITH ORDINALITY AS pair(amount,n)
      `;
      });
    await insert([-2, 2, -3, 3]);
    for (const amounts of [
      [-2, 3, -3, 2],
      [-2, 2, -3],
      [-2, 2, -3, 4],
    ]) {
      await expect(insert(amounts)).rejects.toThrow("unbalanced ledger journal");
    }
  }));
