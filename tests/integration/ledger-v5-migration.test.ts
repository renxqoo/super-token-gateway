import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { assertSchemaVersion, createLedgerQueries, migrate, SCHEMA_VERSION } from "@gateway/ledger";
import { expandIncomingOutboxEvents } from "../../apps/console-api/src/outbox-batch.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
import { applyRolesSql, asRole, pgArray } from "./helpers/ledger-v5-helpers.ts";
import {
  createSupplierLeaseRow as createSupplierLease,
  createWalletLeaseRow as createWalletLease,
  supEntry,
  supHold,
} from "./helpers/ledger-v5-r2-helpers.ts";

const ZERO_DIGEST = "0".repeat(64);
const CLEAN = {
  ok: true,
  unbalanced_journals: 0,
  broken_lots: 0,
  wallet_mismatches: 0,
  reservation_mismatches: 0,
  customer_ledger_mismatches: 0,
  supplier_ledger_mismatches: 0,
  open_holds: 0,
  unknown_holds: 0,
};

function creditCash(
  f: Awaited<ReturnType<typeof seedFixture>>,
  accountId: string,
  ref: string,
  amount: string,
) {
  return f.ledger.creditWallet({
    billing_account_id: accountId,
    currency: "PTS",
    external_ref: ref,
    amount_atoms: amount,
    kind: "CASH",
  });
}

type AcquireItem = {
  requestId: string;
  billingAccountId: string;
  walletId: string;
  operation: string;
  fingerprint: string;
  heldAtoms: string;
  supplierHoldsJson: string;
  walletLeaseId: string;
  supplierLeaseId: string;
  expiresAt: string;
};

async function runAcquireFn(
  tx: SQL,
  nodeId: string,
  wlIds: string[],
  slIds: string[],
  items: AcquireItem[],
  idempotencyKeys?: (string | null)[],
): Promise<string[]> {
  const col = (fn: (x: AcquireItem) => string | null) => pgArray(items.map(fn));
  const nulls = col(() => null);
  const tail = idempotencyKeys === undefined ? tx`` : tx`, ${pgArray(idempotencyKeys)}::text[]`;
  const [row] = await tx<{ admitted: string[] }[]>`
    SELECT public.acquire_leased_holds(
      ${nodeId}, ${pgArray(wlIds)}::uuid[], ${pgArray(slIds)}::uuid[],
      ${col((x) => x.requestId)}::uuid[], ${col((x) => x.billingAccountId)}::uuid[], ${col((x) => x.walletId)}::uuid[],
      ${nulls}::uuid[], ${nulls}::uuid[], ${nulls}::numeric[], ${nulls}::numeric[],
      ${col((x) => x.operation)}::text[], ${col(() => "gpt-4o")}::text[], ${col((x) => x.fingerprint)}::text[],
      ${col((x) => x.heldAtoms)}::numeric[], ${col((x) => x.supplierHoldsJson)}::text[],
      ${col((x) => x.walletLeaseId)}::uuid[], ${col((x) => x.supplierLeaseId)}::uuid[],
      ${col((x) => x.expiresAt)}::timestamptz[] ${tail}
    ) AS admitted`;
  return row!.admitted;
}

type CommitItem = {
  chargeId: string;
  eventId: string;
  requestId: string;
  billingAccountId: string;
  walletId: string;
  apiKeyId: string | null;
  walletLeaseId: string;
  supplierLeaseId: string;
  selectedAttemptId: string;
  channelId: string;
  billingPriceId: string | null;
  costVersionId: string | null;
  usageJson: string;
  customerAtoms: string;
  supplierAtoms: string;
};

async function runCommitFn(
  tx: SQL,
  fnName: "commit_leased_batch" | "commit_leased_fast_batch",
  items: CommitItem[],
  coalesceOutbox?: boolean,
): Promise<{ fast: boolean }> {
  const nowMs = Date.now();
  const col = (fn: (x: CommitItem) => string | null) => pgArray(items.map(fn));
  const nulls = col(() => null);
  const fnSql =
    fnName === "commit_leased_batch"
      ? tx`public.commit_leased_batch`
      : tx`public.commit_leased_fast_batch`;
  const tail = coalesceOutbox === undefined ? tx`` : tx`, ${coalesceOutbox}::boolean`;
  const [row] = await tx<{ res: { fast: boolean } }[]>`
    SELECT ${fnSql}(
      ${col((x) => x.chargeId)}::uuid[], ${col((x) => x.eventId)}::uuid[], ${col((x) => x.requestId)}::uuid[],
      ${col((x) => x.billingAccountId)}::uuid[], ${col((x) => x.walletId)}::uuid[], ${col((x) => x.apiKeyId)}::uuid[],
      ${nulls}::uuid[], ${nulls}::numeric[], ${nulls}::numeric[],
      ${col((x) => x.walletLeaseId)}::uuid[], ${col((x) => x.supplierLeaseId)}::uuid[],
      ${col((x) => x.selectedAttemptId)}::uuid[], ${col((x) => x.channelId)}::uuid[],
      ${col(() => "gpt-4o")}::text[], ${col(() => "chat")}::text[], ${col(() => "PTS")}::text[],
      ${col((x) => x.billingPriceId)}::uuid[], ${col((x) => x.costVersionId)}::uuid[],
      ${col((x) => x.usageJson)}::text[], ${col(() => ZERO_DIGEST)}::text[],
      ${col((x) => x.customerAtoms)}::numeric[], ${col((x) => x.supplierAtoms)}::numeric[],
      ${col(() => "USD")}::text[], ${col(() => "[]")}::text[], ${col(() => "CHARGE_CUSTOMER")}::text[],
      ${new Date(nowMs + 60_000).toISOString()}::timestamptz,
      ${new Date(nowMs + 30_000).toISOString()}::timestamptz,
      ${new Date(nowMs).toISOString()}::timestamptz ${tail}
    ) AS res`;
  return row!.res;
}

test("0086 and 0087 upgrade cleanly from 2026121410, set hot-table fillfactor=80, replace signatures, and enforce role isolation", () =>
  withLedgerDb(
    async (db) => {
      await migrate(db, 2026121410);
      await migrate(db);
      expect(await assertSchemaVersion(db)).toBe(SCHEMA_VERSION);
      expect(SCHEMA_VERSION).toBe(2026122101);

      const reloptions = await db<{ relname: string; reloptions: string[] | null }[]>`
        SELECT c.relname, c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('api_key_leases', 'wallet_leases', 'supplier_leases', 'wallets', 'wallet_lots', 'supplier_cells')
        ORDER BY c.relname`;
      expect(reloptions).toHaveLength(6);
      for (const row of reloptions) expect(row.reloptions, row.relname).toContain("fillfactor=80");

      const chargeCols = await db<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'billing_charges'
          AND column_name IN ('primary_lot_id', 'key_spend_counted')
        ORDER BY column_name`;
      expect(chargeCols.map((c) => c.column_name)).toEqual(["key_spend_counted", "primary_lot_id"]);

      const procs = await db<{ proname: string; pronargs: number }[]>`
        SELECT p.proname, p.pronargs::int AS pronargs FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname IN (
          'acquire_leased_holds',
          'commit_leased_batch',
          'commit_leased_fast_batch',
          'open_settled_delivery_review',
          'prune_ledger_hot_tables'
        )
        ORDER BY p.proname, p.pronargs`;
      expect([...procs]).toEqual([
        { proname: "acquire_leased_holds", pronargs: 21 },
        { proname: "commit_leased_batch", pronargs: 31 },
        { proname: "commit_leased_fast_batch", pronargs: 31 },
        { proname: "open_settled_delivery_review", pronargs: 2 },
        { proname: "prune_ledger_hot_tables", pronargs: 4 },
      ]);

      await applyRolesSql(db);
      const sigs = {
        acquire:
          "public.acquire_leased_holds(text,uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],text[],text[],text[],numeric[],text[],uuid[],uuid[],timestamptz[],text[],uuid[],uuid[])",
        commit:
          "public.commit_leased_batch(uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],uuid[],uuid[],uuid[],uuid[],text[],text[],text[],uuid[],uuid[],text[],text[],numeric[],numeric[],text[],text[],text[],timestamptz,timestamptz,timestamptz,boolean,boolean[],uuid[])",
        fast: "public.commit_leased_fast_batch(uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],uuid[],uuid[],uuid[],uuid[],text[],text[],text[],uuid[],uuid[],text[],text[],numeric[],numeric[],text[],text[],text[],timestamptz,timestamptz,timestamptz,boolean,boolean[],uuid[])",
        prune: "public.prune_ledger_hot_tables(timestamptz,timestamptz,timestamptz,integer)",
        review: "public.open_settled_delivery_review(uuid,jsonb)",
      };
      const checks = await db<
        {
          role: string;
          acquire: boolean;
          commit: boolean;
          fast: boolean;
          prune: boolean;
          review: boolean;
        }[]
      >`
        SELECT r.role,
          has_function_privilege(r.role, ${sigs.acquire}, 'EXECUTE') AS acquire,
          has_function_privilege(r.role, ${sigs.commit}, 'EXECUTE') AS commit,
          has_function_privilege(r.role, ${sigs.fast}, 'EXECUTE') AS fast,
          has_function_privilege(r.role, ${sigs.prune}, 'EXECUTE') AS prune,
          has_function_privilege(r.role, ${sigs.review}, 'EXECUTE') AS review
        FROM unnest(ARRAY['public', 'stg_data', 'stg_worker', 'stg_control', 'stg_audit']) AS r(role)`;
      const perm = (
        role: string,
        acquire: boolean,
        commit: boolean,
        fast: boolean,
        prune: boolean,
        review: boolean,
      ) => ({ role, acquire, commit, fast, prune, review });
      expect([...checks]).toEqual([
        perm("public", false, false, false, false, false),
        perm("stg_data", true, true, true, false, true),
        perm("stg_worker", false, false, false, true, true),
        perm("stg_control", false, false, false, false, true),
        perm("stg_audit", false, false, false, false, false),
      ]);

      await expect(
        asRole(
          db,
          "stg_data",
          (tx) => tx`SELECT public.prune_ledger_hot_tables(now(), now(), now(), 10)`,
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(db, "stg_worker", (tx) => runCommitFn(tx, "commit_leased_fast_batch", [])),
      ).rejects.toThrow(/permission denied/);
      await expect(
        asRole(
          db,
          "stg_audit",
          (tx) =>
            tx`SELECT public.open_settled_delivery_review(${crypto.randomUUID()}::uuid, '{"reason":"UNCONFIRMED"}'::jsonb)`,
        ),
      ).rejects.toMatchObject({ errno: "42501" });
    },
    async () => {},
  ));

test("acquire_leased_holds admits distinct and null idempotency keys, skips intra-batch and existing duplicates, and rejects length mismatches", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await applyRolesSql(db);
    const credit = await creditCash(f, f.billingAccount.id, "idem-acq-credit", "10000");
    const nodeId = "node-idem-1";
    const expires = new Date(Date.now() + 60_000).toISOString();
    const wlId = await createWalletLease(
      db,
      nodeId,
      credit.wallet_id,
      credit.lot_id,
      "5000",
      expires,
    );
    const slId = await createSupplierLease(db, nodeId, f.accountA.id, "5000", expires);
    const mk = (operation = "chat", fp = "fp"): AcquireItem => ({
      requestId: crypto.randomUUID(),
      billingAccountId: f.billingAccount.id,
      walletId: credit.wallet_id,
      operation,
      fingerprint: fp,
      heldAtoms: "200",
      supplierHoldsJson: supHold(f.accountA.id, f.channelA.id, crypto.randomUUID()),
      walletLeaseId: wlId,
      supplierLeaseId: slId,
      expiresAt: expires,
    });

    const batch1 = [0, 1, 2, 3, 4].map((i) => mk("chat", `fp-${i}`));
    const admitted1 = await asRole(db, "stg_data", (tx) =>
      runAcquireFn(tx, nodeId, [wlId], [slId], batch1, [
        "k-alpha",
        "k-alpha",
        "k-beta",
        null,
        null,
      ]),
    );
    expect(admitted1.toSorted()).toEqual(
      [
        batch1[0]!.requestId,
        batch1[2]!.requestId,
        batch1[3]!.requestId,
        batch1[4]!.requestId,
      ].toSorted(),
    );

    const stored = await db<{ request_id: string; idempotency_key: string | null }[]>`
      SELECT request_id::text, idempotency_key FROM public.billing_holds
      WHERE request_id = ANY(${batch1.map((x) => x.requestId)}::uuid[])`;
    expect(stored).toHaveLength(4);
    expect(stored.find((r) => r.request_id === batch1[0]!.requestId)?.idempotency_key).toBe(
      "k-alpha",
    );
    expect(stored.find((r) => r.request_id === batch1[1]!.requestId)).toBeUndefined();
    expect(stored.find((r) => r.request_id === batch1[2]!.requestId)?.idempotency_key).toBe(
      "k-beta",
    );
    expect(stored.find((r) => r.request_id === batch1[3]!.requestId)?.idempotency_key).toBeNull();
    expect(stored.find((r) => r.request_id === batch1[4]!.requestId)?.idempotency_key).toBeNull();

    const batch2 = [mk("chat", "fp-dup"), mk("chat", "fp-new"), mk("embeddings", "fp-op")];
    const admitted2 = await asRole(db, "stg_data", (tx) =>
      runAcquireFn(tx, nodeId, [wlId], [slId], batch2, ["k-alpha", "k-gamma", "k-alpha"]),
    );
    expect(admitted2.toSorted()).toEqual([batch2[1]!.requestId, batch2[2]!.requestId].toSorted());

    const defaultItem = mk("chat", "fp-default");
    expect(
      await asRole(db, "stg_data", (tx) => runAcquireFn(tx, nodeId, [wlId], [slId], [defaultItem])),
    ).toEqual([defaultItem.requestId]);

    await expect(
      asRole(db, "stg_data", (tx) =>
        runAcquireFn(tx, nodeId, [wlId], [slId], [mk(), mk()], ["only-one"]),
      ),
    ).rejects.toMatchObject({ errno: "2202E" });
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 7 });
  }));

test("commit_leased_batch settles 2 wallet_leases of the same wallet on the fast path and coalesces outbox events by shard", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await applyRolesSql(db);
    const shardOf = async (id: string) =>
      (await db<{ shard: number }[]>`SELECT public.outbox_shard(${id}::uuid)::int AS shard`)[0]!
        .shard;
    const shard1 = await shardOf(f.billingAccount.id);
    let acct2Id = crypto.randomUUID();
    let shard2 = shard1;
    for (let i = 0; i < 64 && shard2 === shard1; i++) {
      acct2Id = crypto.randomUUID();
      shard2 = await shardOf(acct2Id);
    }
    expect(shard2).not.toBe(shard1);
    await f.catalog.upsertBillingAccount({
      id: acct2Id,
      name: "second-shard-account",
      currency: "PTS",
      rpm: 1000,
      tpm: 100000,
      concurrency: 100,
    });

    const lot1 = await creditCash(f, f.billingAccount.id, "ml-1", "1000");
    const lot2 = await creditCash(f, f.billingAccount.id, "ml-2", "1000");
    const lotOther = await creditCash(f, acct2Id, "ml-3", "1000");
    const nodeId = "node-multi-lease";
    const expires = new Date(Date.now() + 60_000).toISOString();
    const wl1 = await createWalletLease(db, nodeId, lot1.wallet_id, lot1.lot_id, "500", expires);
    const wl2 = await createWalletLease(db, nodeId, lot1.wallet_id, lot2.lot_id, "500", expires);
    const wlOther = await createWalletLease(
      db,
      nodeId,
      lotOther.wallet_id,
      lotOther.lot_id,
      "500",
      expires,
    );
    const sl1 = await createSupplierLease(db, nodeId, f.accountA.id, "5000", expires);

    const mkSpec = (
      acct: string,
      wallet: string,
      wl: string,
      cust: string,
      sup: string,
      usage: string,
    ) => ({
      req: crypto.randomUUID(),
      att: crypto.randomUUID(),
      acct,
      wallet,
      wl,
      charge: crypto.randomUUID(),
      event: crypto.randomUUID(),
      cust,
      sup,
      usage,
    });
    const specs = [
      mkSpec(
        f.billingAccount.id,
        lot1.wallet_id,
        wl1,
        "120",
        "40",
        '{"input_tokens":"70","output_tokens":"50"}',
      ),
      mkSpec(
        f.billingAccount.id,
        lot1.wallet_id,
        wl2,
        "150",
        "55",
        '{"input_tokens":"90","output_tokens":"60"}',
      ),
      mkSpec(
        acct2Id,
        lotOther.wallet_id,
        wlOther,
        "80",
        "25",
        '{"input_tokens":"30","output_tokens":"20"}',
      ),
    ];

    const admitted = await asRole(db, "stg_data", (tx) =>
      runAcquireFn(
        tx,
        nodeId,
        [wl1, wl2, wlOther],
        [sl1],
        specs.map((s, idx) => ({
          requestId: s.req,
          billingAccountId: s.acct,
          walletId: s.wallet,
          operation: "chat",
          fingerprint: `fp-${idx}`,
          heldAtoms: "200",
          supplierHoldsJson: supHold(f.accountA.id, f.channelA.id, s.att),
          walletLeaseId: s.wl,
          supplierLeaseId: sl1,
          expiresAt: expires,
        })),
      ),
    );
    expect(admitted.toSorted()).toEqual(specs.map((s) => s.req).toSorted());

    const commitRes = await asRole(db, "stg_data", (tx) =>
      runCommitFn(
        tx,
        "commit_leased_batch",
        specs.map((s) => ({
          chargeId: s.charge,
          eventId: s.event,
          requestId: s.req,
          billingAccountId: s.acct,
          walletId: s.wallet,
          apiKeyId: null,
          walletLeaseId: s.wl,
          supplierLeaseId: sl1,
          selectedAttemptId: s.att,
          channelId: f.channelA.id,
          billingPriceId: f.flatBillingPrice.id,
          costVersionId: f.costPrice.id,
          usageJson: s.usage,
          customerAtoms: s.cust,
          supplierAtoms: s.sup,
        })),
        true,
      ),
    );
    expect(commitRes.fast).toBe(true);

    const charges = await db<
      {
        id: string;
        primary_lot_id: string | null;
        lot_allocations: unknown[];
        key_spend_counted: boolean;
        customer_journal_id: string;
      }[]
    >`
      SELECT id::text, primary_lot_id::text, lot_allocations, key_spend_counted, customer_journal_id::text
      FROM public.billing_charges
      WHERE id = ANY(${specs.map((s) => s.charge)}::uuid[])`;
    const chA = charges.find((c) => c.id === specs[0]!.charge)!;
    const chB = charges.find((c) => c.id === specs[1]!.charge)!;
    expect(chA).toMatchObject({
      primary_lot_id: lot1.lot_id,
      lot_allocations: [],
      key_spend_counted: false,
    });
    expect(chB).toMatchObject({
      primary_lot_id: lot2.lot_id,
      lot_allocations: [],
      key_spend_counted: false,
    });
    expect(chA.customer_journal_id).not.toBe(chB.customer_journal_id);

    const queries = createLedgerQueries(db);
    expect((await queries.getRequestBilling(specs[0]!.req)).charge?.lotAllocations).toEqual([
      { lot_id: lot1.lot_id, amount_atoms: "120", refunded_atoms: "0" },
    ]);
    expect((await queries.getRequestBilling(specs[1]!.req)).charge?.lotAllocations).toEqual([
      { lot_id: lot2.lot_id, amount_atoms: "150", refunded_atoms: "0" },
    ]);

    const outbox = await db<
      {
        shard: number;
        event_id: string;
        kind: string;
        request_id: string | null;
        billing_account_id: string;
        payload: {
          version: number;
          count: number;
          dict: Record<string, unknown[]>;
          rows: unknown[][];
        };
      }[]
    >`SELECT shard::int AS shard, event_id::text, kind, request_id::text, billing_account_id::text, payload FROM public.outbox_events WHERE kind = 'billing.settled_batch' ORDER BY shard ASC`;
    expect(outbox).toHaveLength(2);
    const s1 = outbox.find((r) => r.shard === shard1)!;
    const s2 = outbox.find((r) => r.shard === shard2)!;
    const b64 = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");
    expect(s1).toMatchObject({
      event_id: specs[0]!.event,
      request_id: null,
      billing_account_id: f.billingAccount.id,
      payload: { version: 2, count: 2, dict: { accounts: [b64(f.billingAccount.id)] } },
    });
    expect(s1.payload.rows).toHaveLength(2);
    expect(Array.isArray(s1.payload.dict.usages)).toBe(true);
    expect(
      s1.payload.rows.every(
        (r) => [0, 1, 2, 3].every((k) => String(r[k]).length === 22) && typeof r[12] === "number",
      ),
    ).toBe(true);
    expect(s2).toMatchObject({
      event_id: specs[2]!.event,
      request_id: null,
      billing_account_id: acct2Id,
      payload: { version: 2, count: 1 },
    });
    expect(s2.payload.rows).toHaveLength(1);

    const expanded = expandIncomingOutboxEvents([s1, s2]);
    expect(expanded.map((x) => x.event_id)).toEqual(specs.map((s) => s.event));
    for (const [idx, sp] of specs.entries()) {
      expect(expanded[idx]!.payload).toMatchObject({
        event_id: sp.event,
        charge_id: sp.charge,
        request_id: sp.req,
        billing_account_id: sp.acct,
        customer_atoms: sp.cust,
        funded_atoms: sp.cust,
        debt_atoms: "0",
        supplier_cost_atoms: sp.sup,
        wallet_available_atoms: idx < 2 ? "1000" : "500",
        outcome: "SETTLED",
      });
    }
    expect(await f.ledger.auditConservation()).toEqual(CLEAN);
  }));

test("commit_leased_fast_batch settles with zero billing_holds under stg_data and rejects all safety guard conditions", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await applyRolesSql(db);
    const c1 = await creditCash(f, f.billingAccount.id, "fast-1", "5000");
    const c2 = await creditCash(f, f.billingAccount.id, "fast-2", "5000");
    const addKey = (acct: string, name: string, spend_limit_atoms?: string) =>
      f.catalog.upsertApiKey({
        billing_account_id: acct,
        name,
        verifier: `v-${name}`,
        prefix: `stg_${name}`,
        ...(spend_limit_atoms ? { spend_limit_atoms } : {}),
      });
    const unlimitedKey = await addKey(f.billingAccount.id, "unlim");
    const limitedKey = await addKey(f.billingAccount.id, "lim", "1000");
    const otherAcct = await f.catalog.upsertBillingAccount({
      name: "other-owner",
      currency: "PTS",
      rpm: 1000,
      tpm: 100000,
      concurrency: 100,
    });
    const foreignKey = await addKey(otherAcct.id, "for");

    const nodeId = "node-fast-1";
    const expires = new Date(Date.now() + 60_000).toISOString();
    const wl1 = await createWalletLease(db, nodeId, c1.wallet_id, c1.lot_id, "2000", expires);
    const wl2 = await createWalletLease(db, nodeId, c1.wallet_id, c2.lot_id, "2000", expires);
    const sl1 = await createSupplierLease(db, nodeId, f.accountA.id, "2000", expires);

    const mk = (over: Partial<CommitItem> = {}): CommitItem => ({
      chargeId: crypto.randomUUID(),
      eventId: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      billingAccountId: f.billingAccount.id,
      walletId: c1.wallet_id,
      apiKeyId: unlimitedKey.id,
      walletLeaseId: wl1,
      supplierLeaseId: sl1,
      selectedAttemptId: crypto.randomUUID(),
      channelId: f.channelA.id,
      billingPriceId: f.flatBillingPrice.id,
      costVersionId: f.costPrice.id,
      usageJson: '{"input_tokens":"50","output_tokens":"50"}',
      customerAtoms: "100",
      supplierAtoms: "40",
      ...over,
    });
    const runFast = (items: CommitItem[], coalesce = false) =>
      asRole(db, "stg_data", (tx) => runCommitFn(tx, "commit_leased_fast_batch", items, coalesce));

    const item1 = mk({ walletLeaseId: wl1, customerAtoms: "100", supplierAtoms: "40" });
    const item2 = mk({
      walletLeaseId: wl2,
      apiKeyId: null,
      customerAtoms: "150",
      supplierAtoms: "60",
    });
    expect((await runFast([item1, item2], true)).fast).toBe(true);
    expect(await db`SELECT count(*)::int AS n FROM public.billing_holds`).toEqual([{ n: 0 }]);
    expect(
      await db`SELECT count(*)::int AS n FROM public.billing_charges WHERE request_id IN (${item1.requestId}::uuid, ${item2.requestId}::uuid)`,
    ).toEqual([{ n: 2 }]);
    expect(
      await db`SELECT kind, (payload->>'version')::int AS version, (payload->>'count')::int AS count FROM public.outbox_events WHERE event_id = ${item1.eventId}::uuid`,
    ).toEqual([{ kind: "billing.settled_batch", version: 2, count: 2 }]);
    const fastCharges = await db<
      {
        request_id: string;
        primary_lot_id: string | null;
        lot_allocations: unknown[];
        key_spend_counted: boolean;
      }[]
    >`SELECT request_id::text, primary_lot_id::text, lot_allocations, key_spend_counted FROM public.billing_charges WHERE request_id IN (${item1.requestId}::uuid, ${item2.requestId}::uuid)`;
    expect(fastCharges.find((c) => c.request_id === item1.requestId)).toMatchObject({
      primary_lot_id: c1.lot_id,
      lot_allocations: [],
      key_spend_counted: false,
    });
    expect(fastCharges.find((c) => c.request_id === item2.requestId)).toMatchObject({
      primary_lot_id: c2.lot_id,
      lot_allocations: [],
      key_spend_counted: false,
    });

    const single = mk({ walletLeaseId: wl1, customerAtoms: "75", supplierAtoms: "30" });
    expect((await runFast([single], false)).fast).toBe(true);
    expect(
      await db`SELECT kind, request_id::text FROM public.outbox_events WHERE event_id = ${single.eventId}::uuid`,
    ).toEqual([{ kind: "billing.settled", request_id: single.requestId }]);
    expect(await f.ledger.auditConservation()).toEqual(CLEAN);

    expect(await runFast([mk({ apiKeyId: limitedKey.id })])).toEqual({ fast: false });
    expect(await runFast([mk({ apiKeyId: foreignKey.id })])).toEqual({ fast: false });
    expect(await runFast([mk({ requestId: item1.requestId })])).toEqual({ fast: false });
    const dupReq = crypto.randomUUID();
    expect(await runFast([mk({ requestId: dupReq }), mk({ requestId: dupReq })])).toEqual({
      fast: false,
    });

    await db`INSERT INTO public.inference_risk_limits (scope, scope_id, currency, mode, max_exposure_atoms, max_request_atoms) VALUES ('PLATFORM', '*', 'USD', 'ENFORCE', 100000, 10000)`;
    expect(await runFast([mk()])).toEqual({ fast: false });
    await db`DELETE FROM public.inference_risk_limits`;

    const existingHoldReq = crypto.randomUUID();
    await db`INSERT INTO public.billing_holds (request_id, billing_account_id, wallet_id, operation, model, fingerprint, held_atoms, credit_atoms, lot_allocations, supplier_holds, wallet_lease_id, supplier_lease_id, state, expires_at) VALUES (${existingHoldReq}::uuid, ${f.billingAccount.id}::uuid, ${c1.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-held', 50, 0, '[]'::jsonb, ${[supEntry(f.accountA.id, f.channelA.id, crypto.randomUUID())]}::jsonb, ${wl1}::uuid, ${sl1}::uuid, 'HELD', ${expires}::timestamptz)`;
    expect(await runFast([mk({ requestId: existingHoldReq })])).toEqual({ fast: false });
    expect(await runFast([mk({ customerAtoms: "1800" })])).toEqual({ fast: false });
    await db`DELETE FROM public.billing_holds WHERE request_id = ${existingHoldReq}::uuid`;

    await db`INSERT INTO public.enterprise_accounts (billing_account_id) VALUES (${f.billingAccount.id}::uuid)`;
    expect(await runFast([mk()])).toEqual({ fast: false });
    await db`DELETE FROM public.enterprise_accounts WHERE billing_account_id = ${f.billingAccount.id}::uuid`;

    await db`UPDATE public.upstream_accounts SET state = 'DISABLED' WHERE id = ${f.accountA.id}::uuid`;
    expect(await runFast([mk()])).toEqual({ fast: false });
    await db`UPDATE public.upstream_accounts SET state = 'ACTIVE' WHERE id = ${f.accountA.id}::uuid`;

    await db`UPDATE public.wallets SET freeze_reason = 'manual' WHERE id = ${c1.wallet_id}::uuid`;
    expect(await runFast([mk()])).toEqual({ fast: false });
    await db`UPDATE public.wallets SET freeze_reason = NULL WHERE id = ${c1.wallet_id}::uuid`;

    expect(await f.ledger.auditConservation()).toEqual(CLEAN);
  }));

test("prune_ledger_hot_tables removes only eligible expired holds, fully-acked outbox rows, and completed logs under stg_worker", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await applyRolesSql(db);
    const credit = await creditCash(f, f.billingAccount.id, "prune-credit", "5000");

    const oldTs = new Date(Date.now() - 48 * 3600_000).toISOString();
    const cutoffTs = new Date(Date.now() - 24 * 3600_000).toISOString();
    const recentTs = new Date(Date.now() - 1 * 3600_000).toISOString();
    const futureTs = new Date(Date.now() + 60_000).toISOString();

    const insertHold = async (
      state: "SETTLED" | "RELEASED",
      closedAt: string,
      opts: {
        idem?: string;
        review?: Record<string, unknown>;
        supplier?: Record<string, unknown>[];
      } = {},
    ) => {
      const id = crypto.randomUUID();
      await db`INSERT INTO public.billing_holds (request_id, billing_account_id, wallet_id, operation, model, idempotency_key, fingerprint, held_atoms, credit_atoms, lot_allocations, supplier_holds, state, expires_at, created_at, closed_at, delivery_review) VALUES (${id}::uuid, ${f.billingAccount.id}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', ${opts.idem ?? null}, 'fp-prune', 0, 0, '[]'::jsonb, ${opts.supplier ?? []}::jsonb, ${state}, ${futureTs}::timestamptz, ${oldTs}::timestamptz, ${closedAt}::timestamptz, ${opts.review ?? null}::jsonb)`;
      return id;
    };

    const hSettledOld = await insertHold("SETTLED", oldTs);
    const hReleasedOld = await insertHold("RELEASED", oldTs);
    const hRecent = await insertHold("SETTLED", recentTs);
    const hIdem = await insertHold("SETTLED", oldTs, { idem: "keep-idem" });
    const hReview = await insertHold("SETTLED", oldTs, { review: { reason: "NO_OUTPUT" } });
    const hUnkSup = await insertHold("SETTLED", oldTs, {
      supplier: [supEntry(f.accountA.id, f.channelA.id, crypto.randomUUID(), "UNKNOWN", "0")],
    });
    const hOverrun = await insertHold("SETTLED", oldTs, {
      supplier: [
        supEntry(f.accountA.id, f.channelA.id, crypto.randomUUID(), "SETTLED", "0", {
          overrun: { state: "PENDING" },
        }),
      ],
    });
    const hPoll = await insertHold("SETTLED", oldTs);
    await db`INSERT INTO public.billing_reconciliation_polls (attempt_id, request_id, poll_count, next_at) VALUES (${crypto.randomUUID()}::uuid, ${hPoll}::uuid, 1, ${futureTs}::timestamptz)`;
    const hReceipt = await insertHold("SETTLED", oldTs);
    await db`INSERT INTO public.billing_reconciliation_receipts (attempt_id, request_id, account_id, channel_id, currency, provider_request_id, evidence_ref, actor, verdict, supplier_cost_atoms) VALUES (${crypto.randomUUID()}::uuid, ${hReceipt}::uuid, ${f.accountA.id}::uuid, ${f.channelA.id}::uuid, 'USD', 'prov-req-prune', 'ev-ref-prune', 'tester', 'FINAL', 10)`;
    const hResolution = await insertHold("SETTLED", oldTs);
    await db`INSERT INTO public.billing_resolutions (id, request_id, action, reason, actor) VALUES (${crypto.randomUUID()}::uuid, ${hResolution}::uuid, 'RELEASE', 'resolved', 'tester')`;
    const hWaiver = await insertHold("RELEASED", oldTs);
    await db`INSERT INTO public.billing_reconciliation_budgets (currency, limit_atoms, used_atoms) VALUES ('USD', 1000, 0) ON CONFLICT (currency) DO NOTHING`;
    const [policy] = await db<
      { id: string }[]
    >`INSERT INTO public.billing_reconciliation_policies (billing_account_id, channel_id, supplier_currency, enabled, include_historical, age_seconds, max_customer_atoms, limit_atoms) VALUES (${f.billingAccount.id}::uuid, ${f.channelA.id}::uuid, 'USD', true, true, 60, 100, 1000) RETURNING id::text`;
    await db`INSERT INTO public.billing_reconciliation_waivers (request_id, attempt_id, policy_id, billing_account_id, channel_id, supplier_currency, supplier_risk_atoms, customer_released_atoms) VALUES (${hWaiver}::uuid, ${crypto.randomUUID()}::uuid, ${policy!.id}::uuid, ${f.billingAccount.id}::uuid, ${f.channelA.id}::uuid, 'USD', 10, 10)`;

    const logOldDone = crypto.randomUUID();
    const logOldOpen = crypto.randomUUID();
    const logRecent = crypto.randomUUID();
    await db`INSERT INTO public.inference_request_logs (request_id, started_at, duration_ms, operation, status, attempts) VALUES (${logOldDone}::uuid, ${oldTs}::timestamptz, 12, 'chat', 200, '[]'::jsonb), (${logOldOpen}::uuid, ${oldTs}::timestamptz, 0, 'chat', NULL, '[]'::jsonb), (${logRecent}::uuid, ${recentTs}::timestamptz, 15, 'chat', 200, '[]'::jsonb)`;

    const [shardRow] = await db<
      { shard: number }[]
    >`SELECT public.outbox_shard(${f.billingAccount.id}::uuid)::int AS shard`;
    const shard = shardRow!.shard;
    const addOutbox = async (createdAt: string) => {
      const eventId = crypto.randomUUID();
      const [row] = await db<
        { seq: string }[]
      >`INSERT INTO public.outbox_events (event_id, kind, billing_account_id, payload, created_at) VALUES (${eventId}::uuid, 'billing.settled', ${f.billingAccount.id}::uuid, '{}'::jsonb, ${createdAt}::timestamptz) RETURNING seq::text`;
      return { eventId, seq: Number(row!.seq) };
    };
    const evOldBoth = await addOutbox(oldTs);
    const evOldOne = await addOutbox(oldTs);
    const evRecent = await addOutbox(recentTs);

    const runPrune = (limit = 5000) =>
      asRole(db, "stg_worker", async (tx) => {
        const [row] = await tx<
          { res: { pruned_holds: number; pruned_outbox: number; pruned_request_logs: number } }[]
        >`SELECT public.prune_ledger_hot_tables(${cutoffTs}::timestamptz, ${cutoffTs}::timestamptz, ${cutoffTs}::timestamptz, ${limit}::integer) AS res`;
        return row!.res;
      });

    await expect(runPrune(0)).rejects.toMatchObject({ errno: "22023" });
    await expect(runPrune(50001)).rejects.toMatchObject({ errno: "22023" });
    expect(await runPrune()).toEqual({ pruned_holds: 2, pruned_outbox: 0, pruned_request_logs: 1 });

    const leftHolds = (
      await db<{ request_id: string }[]>`SELECT request_id::text FROM public.billing_holds`
    )
      .map((r) => r.request_id)
      .toSorted();
    expect(leftHolds).toEqual(
      [
        hRecent,
        hIdem,
        hReview,
        hUnkSup,
        hOverrun,
        hPoll,
        hReceipt,
        hResolution,
        hWaiver,
      ].toSorted(),
    );
    expect(leftHolds).not.toContain(hSettledOld);
    expect(leftHolds).not.toContain(hReleasedOld);

    const leftLogs = (
      await db<{ request_id: string }[]>`SELECT request_id::text FROM public.inference_request_logs`
    )
      .map((r) => r.request_id)
      .toSorted();
    expect(leftLogs).toEqual([logOldOpen, logRecent].toSorted());

    await db`INSERT INTO public.outbox_consumers (name) VALUES ('consumer-a'), ('consumer-b')`;
    await db`INSERT INTO public.outbox_consumer_shards (name, shard, acked_seq) VALUES ('consumer-a', ${shard}::smallint, ${evRecent.seq}::bigint)`;
    expect((await runPrune()).pruned_outbox).toBe(0);

    await db`INSERT INTO public.outbox_consumer_shards (name, shard, acked_seq) VALUES ('consumer-b', ${shard}::smallint, ${evOldBoth.seq}::bigint)`;
    expect(await runPrune()).toEqual({ pruned_holds: 0, pruned_outbox: 1, pruned_request_logs: 0 });
    const leftOutbox = () =>
      db<
        { event_id: string }[]
      >`SELECT event_id::text FROM public.outbox_events WHERE event_id IN (${evOldBoth.eventId}::uuid, ${evOldOne.eventId}::uuid, ${evRecent.eventId}::uuid)`.then(
        (rows) => rows.map((r) => r.event_id).toSorted(),
      );
    expect(await leftOutbox()).toEqual([evOldOne.eventId, evRecent.eventId].toSorted());

    await db`UPDATE public.outbox_consumer_shards SET acked_seq = ${evRecent.seq}::bigint WHERE name = 'consumer-b' AND shard = ${shard}::smallint`;
    expect((await runPrune()).pruned_outbox).toBe(1);
    expect(await leftOutbox()).toEqual([evRecent.eventId]);
  }));
