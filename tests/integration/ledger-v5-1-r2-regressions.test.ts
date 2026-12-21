import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  createLedgerQueries,
  fastUuid,
  getApiKeySpend,
  type AcquireHoldInput,
  type CommitTerminalInput,
  type LedgerOptions,
  type SpendLimitWindow,
} from "@gateway/ledger";
import { createLeaseManager } from "../../packages/ledger/src/lease-manager.ts";
import { resolveSettlementLanes, supplierCellsPerLane } from "../../packages/ledger/src/funds.ts";
import { createTransactionalHoldBatch } from "../../packages/ledger/src/transactional-holds.ts";
import { waitForLockWaiter } from "./helpers/ledger-v5-helpers.ts";
import {
  callAcquireLeasedHolds,
  callLeasedCommitRpc,
  createSupplierLeaseRow,
  createWalletLeaseRow,
  supEntry,
  type AcquireRowSpec,
} from "./helpers/ledger-v5-r2-helpers.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const CONSERVATION_CLEAN = {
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

type Fixture = Awaited<ReturnType<typeof seedFixture>>;

function makeEngine(db: SQL, options: LedgerOptions = {}) {
  return createLedgerEngine(db, {
    batchWindowMs: 2,
    maxBatchSize: 64,
    leaseIdleReleaseMs: 30_000,
    walletLeaseIdleReleaseMs: 30_000,
    ...options,
  });
}

async function setupFundedKey(
  f: Fixture,
  tag: string,
  spendLimitAtoms: string | null,
  spendLimitWindow: SpendLimitWindow = "DAILY",
) {
  const acctId = f.billingAccount.id;
  await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "PTS",
    external_ref: `${tag}-cash`,
    amount_atoms: "10000000",
    kind: "CASH",
  });
  await f.ledger.rechargeSupplier({
    account_id: f.accountA.id,
    currency: "USD",
    external_ref: `${tag}-sup-a`,
    amount_atoms: "10000000",
  });
  const key = await f.catalog.upsertApiKey({
    billing_account_id: acctId,
    name: `k-${tag}`,
    verifier: `v-${tag}`,
    prefix: `stg_${tag.slice(0, 6)}`,
    spend_limit_atoms: spendLimitAtoms,
    spend_limit_window: spendLimitWindow,
  });
  return { acctId, key };
}

function holdInput(
  f: Fixture,
  acctId: string,
  apiKeyId: string | null,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
): AcquireHoldInput {
  return {
    request_id: overrides.request_id ?? fastUuid(),
    billing_account_id: acctId,
    api_key_id: apiKeyId,
    currency: "PTS",
    customer_atoms: overrides.customer_atoms ?? "100",
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: overrides.supplier_atoms ?? "50",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: overrides.idempotency_key ?? null,
    fingerprint: "fp-r2",
    expires_at: expiresAt,
    attempt_id: overrides.attempt_id ?? fastUuid(),
    ...overrides,
  };
}

function commitInput(
  f: Fixture,
  acctId: string,
  requestId: string,
  attemptId: string,
  inputTokens = "100",
): CommitTerminalInput {
  return {
    request_id: requestId,
    billing_account_id: acctId,
    selected_attempt_id: attemptId,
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

function collectPlanNodes(node: Record<string, unknown>, out: Record<string, unknown>[] = []) {
  out.push(node);
  const children = node.Plans;
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child && typeof child === "object") {
        collectPlanNodes(child as Record<string, unknown>, out);
      }
    }
  }
  return out;
}

test("listCharges short-circuits without scanning billing_charges when api_key_id does not exist", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "r2-f1", null, "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const input = holdInput(f, acctId, key.id, expiresAt);
    expect((await f.ledger.acquireHold(input)).ok).toBe(true);
    expect(
      (await f.ledger.commitTerminal(commitInput(f, acctId, input.request_id, input.attempt_id)))
        .ok,
    ).toBe(true);

    const readChargeScans = async () => {
      await db`SELECT pg_stat_force_next_flush()`;
      const [row] = await db<{ seq_scan: string; idx_scan: string }[]>`
        SELECT
          coalesce(sum(s.seq_scan), 0)::text AS seq_scan,
          coalesce(sum(s.idx_scan), 0)::text AS idx_scan
        FROM pg_stat_user_tables s
        JOIN pg_inherits ih ON ih.inhrelid = s.relid
        WHERE ih.inhparent = 'public.billing_charges'::regclass
      `;
      return { seq: BigInt(row!.seq_scan), idx: BigInt(row!.idx_scan) };
    };
    const queries = createLedgerQueries(db);
    const before = await readChargeScans();

    const unknownKeyId = fastUuid();
    const offsetRes = await queries.listCharges({ api_key_id: unknownKeyId, limit: 25, offset: 5 });
    expect(offsetRes).toEqual({ items: [], total: 0, limit: 25, offset: 5 });

    const cursorRes = await queries.listCharges({
      api_key_id: unknownKeyId,
      cursor: null,
      limit: 25,
    });
    expect(cursorRes).toEqual({ items: [], next_cursor: null });

    const after = await readChargeScans();
    expect(after.seq - before.seq).toBe(0n);
    expect(after.idx - before.idx).toBe(0n);

    const knownRes = await queries.listCharges({ api_key_id: key.id });
    expect(knownRes.items).toHaveLength(1);
    expect(knownRes.items[0]!.requestId).toBe(input.request_id);
    const afterKnown = await readChargeScans();
    expect(afterKnown.seq + afterKnown.idx).toBeGreaterThan(after.seq + after.idx);
    await f.ledger.drain();
  });
});

test("getApiKeySpend pushes created_at range into billing_charges_billing_account_created_idx while preserving hold-creation window filtering", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "r2-f2", null, "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    const oldHoldInput = holdInput(f, acctId, key.id, expiresAt, { customer_atoms: "200" });
    expect((await f.ledger.acquireHold(oldHoldInput)).ok).toBe(true);
    expect(
      (
        await f.ledger.commitTerminal(
          commitInput(f, acctId, oldHoldInput.request_id, oldHoldInput.attempt_id, "120"),
        )
      ).ok,
    ).toBe(true);
    await db`
      UPDATE public.billing_holds
      SET created_at = date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '2 hours'
      WHERE request_id = ${oldHoldInput.request_id}::uuid
    `;

    const currentInput = holdInput(f, acctId, key.id, expiresAt, { customer_atoms: "300" });
    expect((await f.ledger.acquireHold(currentInput)).ok).toBe(true);
    expect(
      (
        await f.ledger.commitTerminal(
          commitInput(f, acctId, currentInput.request_id, currentInput.attempt_id, "250"),
        )
      ).ok,
    ).toBe(true);

    const spend = await getApiKeySpend(db, key.id);
    expect(spend).not.toBeNull();
    expect(spend!.spent_atoms).toBe("250");

    const windowStartIso = spend!.spend_window_start;
    const planRoot = await db.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const [planRow] = await tx<{ "QUERY PLAN": { Plan: Record<string, unknown> }[] }[]>`
        EXPLAIN (FORMAT JSON)
        SELECT coalesce(sum(c.customer_atoms - c.refunded_atoms), 0)::text AS spent_atoms
        FROM public.billing_charges c
        LEFT JOIN public.billing_holds h ON h.request_id = c.request_id
        WHERE c.billing_account_id = ${acctId}::uuid
          AND c.api_key_id = ${key.id}::uuid
          AND coalesce(h.key_reserved_atoms, 0) = 0
          AND NOT c.key_spend_counted
          AND c.created_at >= greatest(${windowStartIso}::timestamptz, ${windowStartIso}::timestamptz)
          AND coalesce(h.created_at, c.created_at) >= greatest(${windowStartIso}::timestamptz, ${windowStartIso}::timestamptz)
      `;
      return planRow!["QUERY PLAN"][0]!.Plan;
    });

    const nodes = collectPlanNodes(planRoot);
    const chargeIdxNode = nodes.find(
      (node) =>
        typeof node["Index Name"] === "string" &&
        /^billing_charges_\d{6}_billing_account_id_created_at_idx$/.test(node["Index Name"]),
    );
    expect(chargeIdxNode).toBeDefined();
    const indexCond = String(chargeIdxNode!["Index Cond"] ?? "");
    expect(indexCond).toContain("billing_account_id");
    expect(indexCond).toContain("created_at");
    await f.ledger.drain();
  });
});

test("createTransactionalHoldBatch discards newly granted api_key_lease when invalidated while transaction is in flight", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "r2-f3", "100000", "DAILY");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    const controlLeases = createLeaseManager(
      db,
      { leaseIdleReleaseMs: 30_000, walletLeaseIdleReleaseMs: 30_000 },
      32,
    );
    const controlBatch = createTransactionalHoldBatch(db, controlLeases);
    try {
      const controlItems = Array.from({ length: 4 }, () =>
        holdInput(f, acctId, key.id, expiresAt, { customer_atoms: "100" }),
      );
      const controlResults = await Promise.all(await controlBatch(controlItems));
      for (const r of controlResults) expect(r.ok).toBe(true);
      expect(controlLeases.hasApiKey(key.id)).toBe(true);
      for (const item of controlItems)
        expect(await f.ledger.releaseHold(item.request_id)).toBe(true);
    } finally {
      controlLeases.stopAcquiring();
      await controlLeases.releaseIdleLeases();
    }

    for (const mode of ["per_key", "global"] as const) {
      const leases = createLeaseManager(
        db,
        { leaseIdleReleaseMs: 30_000, walletLeaseIdleReleaseMs: 30_000 },
        32,
      );
      const acquireBatch = createTransactionalHoldBatch(db, leases);
      let releaseLock: () => void = () => undefined;
      let blocker: Promise<void> | null = null;
      try {
        let locked!: () => void;
        const lockAcquired = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const lockHeld = new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        blocker = db.begin(async (tx) => {
          await tx`SELECT id FROM public.api_keys WHERE id = ${key.id}::uuid FOR UPDATE`;
          locked();
          await lockHeld;
        });
        await lockAcquired;

        const racingItems = Array.from({ length: 4 }, () =>
          holdInput(f, acctId, key.id, expiresAt, { customer_atoms: "100" }),
        );
        const batchPromise = acquireBatch(racingItems);

        const deadline = Date.now() + 5_000;
        let waiting = false;
        while (Date.now() < deadline) {
          const [waitRow] = await db<{ count: string }[]>`
            SELECT count(*)::text AS count
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND pid <> pg_backend_pid()
              AND wait_event_type = 'Lock'
          `;
          if (Number(waitRow?.count ?? 0) > 0) {
            waiting = true;
            break;
          }
          await Bun.sleep(10);
        }
        expect(waiting).toBe(true);

        if (mode === "per_key") leases.invalidateApiKey(key.id);
        else leases.invalidateAllApiKeys();
        releaseLock();
        await blocker;
        blocker = null;

        const racingResults = await Promise.all(await batchPromise);
        for (const r of racingResults) expect(r.ok).toBe(true);
        expect(leases.hasApiKey(key.id)).toBe(false);

        const [activeLeaseCount] = await db<{ count: string }[]>`
          SELECT count(*)::text AS count
          FROM public.api_key_leases
          WHERE api_key_id = ${key.id}::uuid AND state = 'ACTIVE'
        `;
        expect(Number(activeLeaseCount!.count)).toBe(0);

        const [keyRow] = await db<{ reserved_atoms: string }[]>`
          SELECT reserved_atoms::text AS reserved_atoms
          FROM public.api_keys
          WHERE id = ${key.id}::uuid
        `;
        expect(keyRow!.reserved_atoms).toBe("400");

        for (const item of racingItems) {
          expect(await f.ledger.releaseHold(item.request_id)).toBe(true);
        }
      } finally {
        releaseLock();
        if (blocker) await blocker.catch(() => undefined);
        leases.stopAcquiring();
        await leases.releaseIdleLeases();
      }
    }

    await f.ledger.drain();
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("materialized leased settlement fallback retires stale local api_key_lease before subsequent leased_fast requests", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { acctId, key } = await setupFundedKey(f, "r2-f4", "100000", "DAILY");
    const engine = makeEngine(db, { reservationMode: "leased_fast" });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();

    try {
      const warmItems = Array.from({ length: 4 }, (_, i) =>
        holdInput(f, acctId, key.id, expiresAt, {
          customer_atoms: "100",
          idempotency_key: `warm-r2-f4-${i}`,
        }),
      );
      const warmAcquired = await Promise.all(warmItems.map((item) => engine.acquireHold(item)));
      for (const r of warmAcquired) expect(r.ok).toBe(true);
      const warmSettled = await Promise.all(
        warmItems.map((item) =>
          engine.commitTerminal(commitInput(f, acctId, item.request_id, item.attempt_id)),
        ),
      );
      for (const r of warmSettled) expect(r.ok).toBe(true);

      const [initialLease] = await db<{ id: string }[]>`
        SELECT id::text AS id
        FROM public.api_key_leases
        WHERE api_key_id = ${key.id}::uuid AND state = 'ACTIVE'
        LIMIT 1
      `;
      expect(initialLease).toBeDefined();
      const staleLeaseId = initialLease!.id;

      const materialized = holdInput(f, acctId, key.id, expiresAt, {
        customer_atoms: "100",
        idempotency_key: "mat-r2-f4",
      });
      expect((await engine.acquireHold(materialized)).ok).toBe(true);
      const [attachedHold] = await db<{ api_key_lease_id: string | null }[]>`
        SELECT api_key_lease_id::text AS api_key_lease_id
        FROM public.billing_holds
        WHERE request_id = ${materialized.request_id}::uuid
      `;
      expect(attachedHold?.api_key_lease_id).toBe(staleLeaseId);

      await db`
        UPDATE public.api_key_leases
        SET expires_at = clock_timestamp() - interval '1 second'
        WHERE id = ${staleLeaseId}::uuid
      `;

      const fallbackCommit = await engine.commitTerminal(
        commitInput(f, acctId, materialized.request_id, materialized.attempt_id),
      );
      expect(fallbackCommit.ok).toBe(true);

      const fastAfterFallback = holdInput(f, acctId, key.id, expiresAt, { customer_atoms: "100" });
      expect((await engine.acquireHold(fastAfterFallback)).ok).toBe(true);
      const [holdAfterFallback] = await db<{ api_key_lease_id: string | null }[]>`
        SELECT api_key_lease_id::text AS api_key_lease_id
        FROM public.billing_holds
        WHERE request_id = ${fastAfterFallback.request_id}::uuid
      `;
      expect(holdAfterFallback).toBeDefined();
      expect(holdAfterFallback!.api_key_lease_id).not.toBe(staleLeaseId);
      expect(
        (
          await engine.commitTerminal(
            commitInput(f, acctId, fastAfterFallback.request_id, fastAfterFallback.attempt_id),
          )
        ).ok,
      ).toBe(true);

      await engine.drain();

      const [staleLeaseAfter] = await db<{ state: string }[]>`
        SELECT state
        FROM public.api_key_leases
        WHERE id = ${staleLeaseId}::uuid
      `;
      expect(staleLeaseAfter?.state).toBe("CLOSED");

      const spend = await getApiKeySpend(db, key.id);
      expect(spend?.spent_atoms).toBe("600");
      await f.ledger.drain();
      expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
    } finally {
      await engine.drain();
      await f.ledger.drain();
    }
  });
});

test("billing_charges_supplier_journal_idx uses partial BRIN with pages_per_range=16 and autosummarize=on", async () => {
  await withLedgerDb(async (db) => {
    const [idx] = await db<{ amname: string; reloptions: string[] | null; indexdef: string }[]>`
      SELECT am.amname, c.reloptions, pg_get_indexdef(c.oid) AS indexdef
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_am am ON am.oid = c.relam
      WHERE n.nspname = 'public' AND c.relname = 'billing_charges_supplier_journal_idx'`;
    expect(idx?.amname).toBe("brin");
    expect(idx?.reloptions).toEqual(
      expect.arrayContaining(["pages_per_range=16", "autosummarize=on"]),
    );
    expect(idx?.indexdef).toContain("WHERE (supplier_journal_id IS NOT NULL)");
  });
});

async function seedRpcLeases(
  db: SQL,
  tag: string,
  spendLimit: string | null,
  wlAtoms: string,
  slAtoms: string,
  klAtoms?: string,
) {
  const f = await seedFixture(db);
  const { acctId, key } = await setupFundedKey(f, tag, spendLimit, "DAILY");
  const credit = await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "PTS",
    external_ref: `${tag}-lot`,
    amount_atoms: "100000",
    kind: "CASH",
  });
  const expires = new Date(Date.now() + 60_000).toISOString();
  const nodeId = `node-${tag}`;
  const wlId = await createWalletLeaseRow(
    db,
    nodeId,
    credit.wallet_id,
    credit.lot_id,
    wlAtoms,
    expires,
  );
  const slId = await createSupplierLeaseRow(db, nodeId, f.accountA.id, slAtoms, expires);
  let klId: string | null = null;
  if (klAtoms !== undefined) {
    klId = fastUuid();
    await db`UPDATE public.api_keys SET reserved_atoms = ${klAtoms}::numeric WHERE id = ${key.id}::uuid`;
    await db`
      INSERT INTO public.api_key_leases (id, node_id, api_key_id, billing_account_id, spend_limit_window, window_start, window_expires_at, remaining_atoms, spent_atoms, state, expires_at)
      VALUES (${klId}::uuid, ${nodeId}, ${key.id}::uuid, ${acctId}::uuid, 'DAILY', now() - interval '1 minute', now() + interval '1 day', ${klAtoms}::numeric, 0, 'ACTIVE', ${expires}::timestamptz)`;
  }
  return { f, acctId, key, walletId: credit.wallet_id, nodeId, expires, wlId, slId, klId };
}

type RpcSeed = Awaited<ReturnType<typeof seedRpcLeases>>;

async function expireAndAuditLeases(db: SQL, s: RpcSeed) {
  if (s.klId) {
    await db`UPDATE public.api_key_leases SET expires_at = now() - interval '1 second' WHERE id = ${s.klId}::uuid`;
  }
  await db`UPDATE public.wallet_leases SET expires_at = now() - interval '1 second' WHERE id = ${s.wlId}::uuid`;
  await db`UPDATE public.supplier_leases SET expires_at = now() - interval '1 second' WHERE id = ${s.slId}::uuid`;
  await s.f.ledger.sweepExpiredLeases(10);
  await s.f.ledger.drain();
  expect(await s.f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
}

test("acquire_leased_holds lean branch and supplier_holds fast-paths preserve exact semantics across 0, 1, >1, and invalid entries", async () => {
  await withLedgerDb(async (db) => {
    const s = await seedRpcLeases(db, "t6-sql", "10000", "50000", "100", "5000");
    const klId = s.klId!;
    const mkRow = (
      sh: string,
      itemKlId: string | null = null,
      apiKeyId: string | null = null,
    ): AcquireRowSpec => ({ reqId: fastUuid(), apiKeyId, sh, itemKlId });
    const shOf = (state: string, atoms: string) =>
      supEntry(s.f.accountA.id, s.f.channelA.id, fastUuid(), state, atoms);

    const validLean = mkRow(JSON.stringify([shOf("HELD", "20")]));
    const badKl = mkRow(JSON.stringify([shOf("HELD", "10")]), fastUuid(), s.key.id);
    expect(await callAcquireLeasedHolds(db, s, null, [validLean, badKl])).toEqual([
      validLean.reqId,
    ]);

    const emptySh = mkRow("[]");
    const relInvalid = mkRow(JSON.stringify([{ state: "RELEASED", held_atoms: "not-num" }]));
    const multiOk = mkRow(
      JSON.stringify([shOf("SETTLED", "999"), shOf("HELD", "30"), shOf("UNKNOWN", "20")]),
    );
    expect(
      (await callAcquireLeasedHolds(db, s, null, [emptySh, relInvalid, multiOk])).toSorted(),
    ).toEqual([emptySh.reqId, relInvalid.reqId, multiOk.reqId].toSorted());

    const invalidShs = [
      JSON.stringify([{ state: "HELD", held_atoms: 10 }]),
      JSON.stringify([{ state: "HELD", held_atoms: "01" }]),
      JSON.stringify([shOf("HELD", "5"), { state: "UNKNOWN", held_atoms: "-1" }]),
    ];
    for (const badSh of invalidShs) {
      expect(await callAcquireLeasedHolds(db, s, null, [mkRow(badSh)])).toEqual([]);
      expect(await callAcquireLeasedHolds(db, s, [klId], [mkRow(badSh, klId, s.key.id)])).toEqual(
        [],
      );
    }

    expect(
      await callAcquireLeasedHolds(
        db,
        s,
        [klId],
        [mkRow(JSON.stringify([shOf("HELD", "31")]), klId, s.key.id)],
      ),
    ).toEqual([]);
    const exactFull = mkRow(JSON.stringify([shOf("HELD", "30")]), klId, s.key.id);
    expect(await callAcquireLeasedHolds(db, s, [klId], [exactFull])).toEqual([exactFull.reqId]);

    const runFast = async (supAtoms: string) =>
      (
        await callLeasedCommitRpc(db, "commit_leased_fast_batch", {
          ...s,
          apiKeyId: null,
          klId: null,
          custAtoms: "1",
          supAtoms,
        })
      )[0]!.res.fast;

    expect(await runFast("1")).toBe(false);
    await db`DELETE FROM public.billing_holds WHERE request_id = ${exactFull.reqId}::uuid`;
    expect(await runFast("31")).toBe(false);
    expect(await runFast("30")).toBe(true);

    await db`
      INSERT INTO public.billing_holds (request_id, billing_account_id, wallet_id, operation, model, fingerprint, held_atoms, credit_atoms, lot_allocations, supplier_holds, wallet_lease_id, supplier_lease_id, state, expires_at)
      VALUES (${fastUuid()}::uuid, ${s.acctId}::uuid, ${s.walletId}::uuid, 'chat', 'gpt-4o', 'fp-bad', 0, 0, '[]'::jsonb, '[{"state":"HELD","held_atoms":"bad"}]'::jsonb, ${s.wlId}::uuid, ${s.slId}::uuid, 'HELD', ${s.expires}::timestamptz)`;
    expect(await runFast("0")).toBe(false);
    expect(await callAcquireLeasedHolds(db, s, null, [mkRow("[]")])).toEqual([]);
    await s.f.ledger.drain();
  });
});

test("resolveSettlementLanes defaults strict to 4, leased_fast to 2, and honors env and explicit overrides", () => {
  const prev = process.env.LEDGER_SETTLEMENT_LANES;
  try {
    delete process.env.LEDGER_SETTLEMENT_LANES;
    expect([
      resolveSettlementLanes("strict"),
      resolveSettlementLanes("leased_fast"),
      resolveSettlementLanes("strict", 1),
      resolveSettlementLanes("leased_fast", 4),
    ]).toEqual([4, 2, 1, 4]);
    expect([supplierCellsPerLane(4), supplierCellsPerLane(2), supplierCellsPerLane(1)]).toEqual([
      4, 8, 16,
    ]);
    for (const val of [1, 2, 4] as const) {
      process.env.LEDGER_SETTLEMENT_LANES = String(val);
      expect([resolveSettlementLanes("strict"), resolveSettlementLanes("leased_fast")]).toEqual([
        val,
        val,
      ]);
    }
  } finally {
    if (prev === undefined) delete process.env.LEDGER_SETTLEMENT_LANES;
    else process.env.LEDGER_SETTLEMENT_LANES = prev;
  }
});

test("concurrent upsertApiKey setting spend_limit_atoms serializes with commit_leased_fast_batch via advisory lock 88421007 without overdraft", async () => {
  await withLedgerDb(async (db) => {
    const s = await seedRpcLeases(db, "t7-adv", null, "10000", "10000");
    const base = { ...s, klId: null, supAtoms: "10" };
    const txHeld = Promise.withResolvers<void>();
    const releaseTx = Promise.withResolvers<void>();
    const fastTx = db.begin(async (tx) => {
      const [row] = await callLeasedCommitRpc(tx, "commit_leased_fast_batch", {
        ...base,
        apiKeyId: s.key.id,
        custAtoms: "40",
      });
      txHeld.resolve();
      await releaseTx.promise;
      return row!.res.fast;
    });
    try {
      await txHeld.promise;
      const upsertP = s.f.catalog.upsertApiKey({
        id: s.key.id,
        billing_account_id: s.acctId,
        name: s.key.name,
        verifier: s.key.verifier,
        prefix: s.key.prefix,
        spend_limit_atoms: "50",
        spend_limit_window: "DAILY",
      });
      await waitForLockWaiter(db, "pg_advisory_xact_lock(88421007");
      releaseTx.resolve();
      const [fastOk, updated] = await Promise.all([fastTx, upsertP]);
      expect(fastOk).toBe(true);
      expect(updated.spend_limit_atoms).toBe("50");
    } finally {
      releaseTx.resolve();
    }

    expect(
      (
        await callLeasedCommitRpc(db, "commit_leased_fast_batch", {
          ...base,
          apiKeyId: s.key.id,
          custAtoms: "100",
        })
      )[0]!.res.fast,
    ).toBe(false);

    const exHeld = Promise.withResolvers<void>();
    const releaseEx = Promise.withResolvers<void>();
    const key2 = await s.f.catalog.upsertApiKey({
      billing_account_id: s.acctId,
      name: "k-t7-adv-2",
      verifier: "v-t7-adv-2",
      prefix: "stg_t7a2",
      spend_limit_atoms: null,
      spend_limit_window: "DAILY",
    });
    const tightenTx = db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(88421007, hashtext(${key2.id}::uuid::text))`;
      exHeld.resolve();
      await releaseEx.promise;
      await tx`UPDATE public.api_keys SET spend_limit_atoms = 50 WHERE id = ${key2.id}::uuid`;
    });
    try {
      await exHeld.promise;
      const racingFast = callLeasedCommitRpc(db, "commit_leased_fast_batch", {
        ...base,
        apiKeyId: key2.id,
        custAtoms: "100",
      });
      await waitForLockWaiter(db, "commit_leased_fast_batch");
      releaseEx.resolve();
      const [, [raceRow]] = await Promise.all([tightenTx, racingFast]);
      expect(raceRow!.res.fast).toBe(false);
    } finally {
      releaseEx.resolve();
    }

    expect((await getApiKeySpend(db, key2.id))?.spent_atoms).toBe("0");
    await expireAndAuditLeases(db, s);
  });
});

test("subtransaction rollback on commit_leased_fast_batch and commit_leased_batch fast=false leaves leases and holds untouched", async () => {
  await withLedgerDb(async (db) => {
    const s = await seedRpcLeases(db, "t7-rb", "10000", "5000", "5000", "5000");
    const klId = s.klId!;
    const snap = async () => ({
      kl: (
        await db`SELECT remaining_atoms::text, spent_atoms::text, expires_at::text FROM public.api_key_leases WHERE id = ${klId}::uuid`
      )[0],
      wl: (
        await db`SELECT remaining_atoms::text, spent_atoms::text, spent_lot_id::text, lot_allocations, expires_at::text FROM public.wallet_leases WHERE id = ${s.wlId}::uuid`
      )[0],
      sl: (
        await db`SELECT remaining_atoms::text, spent_atoms::text, expires_at::text FROM public.supplier_leases WHERE id = ${s.slId}::uuid`
      )[0],
    });
    const before = await snap();
    const base = { ...s, apiKeyId: s.key.id, klId, custAtoms: "120", supAtoms: "60" };

    await db`UPDATE public.wallets SET manual_frozen = true, freeze_reason = 'MANUAL' WHERE id = ${s.walletId}::uuid`;
    expect((await callLeasedCommitRpc(db, "commit_leased_fast_batch", base))[0]!.res.fast).toBe(
      false,
    );
    expect(await snap()).toEqual(before);
    await db`UPDATE public.wallets SET manual_frozen = false, freeze_reason = NULL WHERE id = ${s.walletId}::uuid`;

    const holdReqId = fastUuid();
    const holdAttId = fastUuid();
    const sh = JSON.stringify([
      supEntry(s.f.accountA.id, s.f.channelA.id, holdAttId, "HELD", "100"),
    ]);
    expect(
      await callAcquireLeasedHolds(
        db,
        s,
        [klId],
        [{ reqId: holdReqId, apiKeyId: s.key.id, sh, itemKlId: klId, heldAtoms: "200" }],
      ),
    ).toEqual([holdReqId]);

    await db`UPDATE public.wallets SET debt_atoms = 1 WHERE id = ${s.walletId}::uuid`;
    const batchP = { ...base, reqId: holdReqId, attId: holdAttId };
    expect((await callLeasedCommitRpc(db, "commit_leased_batch", batchP))[0]!.res.fast).toBe(false);
    expect(await snap()).toEqual(before);
    const [holdStillHeld] = await db<{ state: string; closed_at: string | null }[]>`
      SELECT state, closed_at::text FROM public.billing_holds WHERE request_id = ${holdReqId}::uuid`;
    expect(holdStillHeld).toEqual({ state: "HELD", closed_at: null });

    await db`UPDATE public.wallets SET debt_atoms = 0 WHERE id = ${s.walletId}::uuid`;
    const rrFast = await db.begin("ISOLATION LEVEL REPEATABLE READ", async (tx) =>
      callLeasedCommitRpc(tx, "commit_leased_fast_batch", base),
    );
    expect(rrFast[0]!.res.fast).toBe(false);
    const rrBatch = await db.begin("ISOLATION LEVEL REPEATABLE READ", async (tx) =>
      callLeasedCommitRpc(tx, "commit_leased_batch", batchP),
    );
    expect(rrBatch[0]!.res.fast).toBe(false);
    expect(await snap()).toEqual(before);

    expect((await callLeasedCommitRpc(db, "commit_leased_batch", batchP))[0]!.res.fast).toBe(true);
    const afterOk = await snap();
    expect([
      afterOk.kl?.remaining_atoms,
      afterOk.wl?.remaining_atoms,
      afterOk.sl?.remaining_atoms,
    ]).toEqual(["4880", "4880", "4940"]);

    await expireAndAuditLeases(db, s);
  });
});
