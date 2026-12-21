import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { rm } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import {
  createLedgerEngine,
  createLedgerQueries,
  exportLedgerArchive,
  fastUuid,
  verifyLedgerArchive,
  type AcquireHoldInput,
  type CommitTerminalInput,
  type LedgerOptions,
} from "@gateway/ledger";
import { expandIncomingOutboxEvents } from "../../apps/console-api/src/outbox-batch.ts";
import { markSettledHoldDeliveryReview } from "../../packages/ledger/src/conversation-delivery.ts";
import { walletLane } from "../../packages/ledger/src/funds.ts";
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
type Ledger = ReturnType<typeof createLedgerEngine>;
type OutboxRow = {
  seq: string;
  event_id: string;
  shard: number;
  kind: string;
  request_id: string | null;
  billing_account_id: string | null;
  payload: { version: number; count: number; dict: Record<string, unknown[]>; rows: unknown[][] };
  payload_bytes: number;
};

const makeEngine = (db: SQL, overrides: LedgerOptions = {}) =>
  createLedgerEngine(db, {
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
    batchWindowMs: 2,
    maxBatchSize: 64,
    ...overrides,
  });

const b64Uuid = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");
const readOutbox = (db: SQL) => db<OutboxRow[]>`
  SELECT seq::text, event_id::text, shard::int AS shard, kind, request_id::text,
    billing_account_id::text, payload, octet_length(payload::text)::int AS payload_bytes
  FROM public.outbox_events ORDER BY seq ASC`;

async function fundAccount(
  f: Fixture,
  acctId: string,
  ref: string,
  walletAtoms = "1000000",
  supplierAtoms = "1000000",
) {
  const credit = await f.ledger.creditWallet({
    billing_account_id: acctId,
    currency: "PTS",
    external_ref: `${ref}-cash`,
    amount_atoms: walletAtoms,
    kind: "CASH",
  });
  await f.ledger.rechargeSupplier({
    account_id: f.accountA.id,
    currency: "USD",
    external_ref: `${ref}-sup`,
    amount_atoms: supplierAtoms,
  });
  return credit;
}

async function acquireReq(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const requestId = overrides.request_id ?? fastUuid();
  const attemptId = overrides.attempt_id ?? crypto.randomUUID();
  const res = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: acctId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "fp-compact",
    customer_atoms: "200",
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: "100",
    expires_at: expiresAt,
    ...overrides,
  });
  return { requestId, attemptId, res };
}

function settleReq(
  ledger: Ledger,
  f: Fixture,
  req: { requestId: string; attemptId: string },
  acctId: string,
  inputTokens: string,
  outputTokens: string,
  overrides: Partial<CommitTerminalInput> = {},
) {
  return ledger.commitTerminal({
    request_id: req.requestId,
    billing_account_id: acctId,
    selected_attempt_id: req.attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
    ...overrides,
  });
}

async function primeLeases(
  ledger: Ledger,
  f: Fixture,
  acctId: string,
  expiresAt: string,
  customerAtoms = "200",
  supplierAtoms = "100",
) {
  const warm = await Promise.all(
    Array.from({ length: 4 }, () =>
      acquireReq(ledger, f, acctId, expiresAt, {
        customer_atoms: customerAtoms,
        supplier_atoms: supplierAtoms,
      }),
    ),
  );
  expect(warm.every((w) => w.res.ok && !w.res.replayed)).toBe(true);
  const settled = await Promise.all(warm.map((w) => settleReq(ledger, f, w, acctId, "50", "50")));
  expect(settled.every((r) => r.ok && !r.replayed)).toBe(true);
}

async function withCompactDb(
  run: (ctx: { db: SQL; f: Fixture; expiresAt: string }) => Promise<void>,
) {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    try {
      await run({ db, f, expiresAt });
    } finally {
      await f.ledger.drain();
    }
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
}

async function withEngine<T>(db: SQL, opts: LedgerOptions, run: (ledger: Ledger) => Promise<T>) {
  const ledger = makeEngine(db, opts);
  try {
    return await run(ledger);
  } finally {
    await ledger.drain();
  }
}

async function assertBalancedBatchJournals(
  db: SQL,
  customerJournalId: string,
  supplierJournalId: string,
) {
  const entries = await db<
    {
      journal_id: string;
      side: string;
      request_id: string | null;
      reference: string;
      atoms: string;
    }[]
  >`
    SELECT journal_id::text, side, request_id::text, reference, atoms::text
    FROM public.ledger_entries
    WHERE journal_id IN (${customerJournalId}::uuid, ${supplierJournalId}::uuid)
    ORDER BY journal_id, ordinal
  `;
  expect(entries.length).toBeGreaterThanOrEqual(4);
  const totals = new Map<string, bigint>();
  for (const entry of entries) {
    expect(entry.request_id).toBeNull();
    expect(entry.reference).toBe(
      entry.side === "CUSTOMER" ? "settle_batch" : "supplier_cost_batch:",
    );
    totals.set(entry.journal_id, (totals.get(entry.journal_id) ?? 0n) + BigInt(entry.atoms));
  }
  expect(totals.get(customerJournalId)).toBe(0n);
  expect(totals.get(supplierJournalId)).toBe(0n);
}

test("strict leased and leased_fast settlements store compact primary_lot_id and batch journals while queries normalize lotAllocations", () =>
  withCompactDb(async ({ db, f, expiresAt }) => {
    const queries = createLedgerQueries(db);
    const credit = await fundAccount(f, f.billingAccount.id, "compact-q");

    const strictReqId = await withEngine(
      db,
      { reservationMode: "strict" },
      async (strictLedger) => {
        await primeLeases(strictLedger, f, f.billingAccount.id, expiresAt);
        const req = await acquireReq(strictLedger, f, f.billingAccount.id, expiresAt);
        expect(req.res).toMatchObject({ ok: true, replayed: false });
        const [hold] = await db<{ wallet_lease_id: string | null }[]>`
        SELECT wallet_lease_id::text FROM public.billing_holds WHERE request_id = ${req.requestId}::uuid
      `;
        expect(hold?.wallet_lease_id).not.toBeNull();
        expect(
          await settleReq(strictLedger, f, req, f.billingAccount.id, "60", "40"),
        ).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: "100",
          supplier_cost_atoms: "50",
        });
        return req.requestId;
      },
    );

    const fastReqId = await withEngine(
      db,
      { reservationMode: "leased_fast" },
      async (fastLedger) => {
        await primeLeases(fastLedger, f, f.billingAccount.id, expiresAt);
        const req = await acquireReq(fastLedger, f, f.billingAccount.id, expiresAt);
        expect(req.res).toMatchObject({ ok: true, replayed: false });
        expect(
          await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${req.requestId}::uuid`,
        ).toEqual([{ n: 0 }]);
        expect(await settleReq(fastLedger, f, req, f.billingAccount.id, "70", "50")).toMatchObject({
          ok: true,
          replayed: false,
          customer_atoms: "120",
          supplier_cost_atoms: "60",
        });
        return req.requestId;
      },
    );

    for (const [requestId, expectedAtoms] of [
      [strictReqId, "100"],
      [fastReqId, "120"],
    ] as const) {
      const [raw] = await db<
        {
          id: string;
          primary_lot_id: string | null;
          lot_allocations: unknown[];
          customer_journal_id: string | null;
          supplier_journal_id: string | null;
        }[]
      >`
        SELECT id::text, primary_lot_id::text, lot_allocations,
          customer_journal_id::text, supplier_journal_id::text
        FROM public.billing_charges
        WHERE request_id = ${requestId}::uuid
      `;
      expect(raw?.primary_lot_id).toBe(credit.lot_id);
      expect(raw?.lot_allocations).toEqual([]);
      expect(raw?.customer_journal_id).not.toBeNull();
      expect(raw?.supplier_journal_id).not.toBeNull();
      await assertBalancedBatchJournals(db, raw!.customer_journal_id!, raw!.supplier_journal_id!);

      const expectedLots = [
        { lot_id: credit.lot_id, amount_atoms: expectedAtoms, refunded_atoms: "0" },
      ];
      const billing = await queries.getRequestBilling(requestId, true);
      expect(billing.charge?.lotAllocations).toEqual(expectedLots);
      expect("primaryLotId" in (billing.charge ?? {})).toBe(false);
      expect(billing.entries.length).toBeGreaterThanOrEqual(4);
      const byJournal = new Map<string, bigint>();
      for (const e of billing.entries) {
        byJournal.set(e.journalId, (byJournal.get(e.journalId) ?? 0n) + BigInt(e.atoms));
      }
      for (const sum of byJournal.values()) expect(sum).toBe(0n);

      const listed = await queries.listCharges({
        billing_account_id: f.billingAccount.id,
        request_id: requestId,
      });
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0]?.lotAllocations).toEqual(expectedLots);
      expect("primaryLotId" in (listed.items[0] ?? {})).toBe(false);
    }

    const slowFallbackAcct = await f.catalog.upsertBillingAccount({
      name: "slow-fallback-compact",
      currency: "PTS",
      rpm: 10000,
      tpm: 10000000,
      concurrency: 1000,
    });
    const creditSlow = (ref: string, amount: string) =>
      f.ledger.creditWallet({
        billing_account_id: slowFallbackAcct.id,
        currency: "PTS",
        external_ref: ref,
        amount_atoms: amount,
        kind: "CASH",
      });
    const slowLot1 = await creditSlow("slow-lot-1", "600");
    const slowLot2 = await creditSlow("slow-lot-2", "50000");
    await withEngine(
      db,
      { reservationMode: "strict", outboxCoalescingMode: "batch", batchWindowMs: 10 },
      async (slowEngine) => {
        await primeLeases(slowEngine, f, slowFallbackAcct.id, expiresAt, "100", "50");
        const [slowLease] = await db<{ lot_len: number }[]>`
          SELECT jsonb_array_length(lot_allocations)::int AS lot_len
          FROM public.wallet_leases WHERE wallet_id = ${slowLot1.wallet_id}::uuid AND state = 'ACTIVE'
        `;
        expect(slowLease?.lot_len).toBe(2);
        await db`DELETE FROM public.outbox_events`;
        const [singleHold, multiHold] = await Promise.all([
          acquireReq(slowEngine, f, slowFallbackAcct.id, expiresAt, {
            customer_atoms: "100",
            supplier_atoms: "50",
          }),
          acquireReq(slowEngine, f, slowFallbackAcct.id, expiresAt, {
            customer_atoms: "600",
            supplier_atoms: "300",
          }),
        ]);
        expect(singleHold.res).toMatchObject({ ok: true, replayed: false });
        expect(multiHold.res).toMatchObject({ ok: true, replayed: false });
        const leasedHolds = await db<{ wallet_lease_id: string | null }[]>`
          SELECT wallet_lease_id::text FROM public.billing_holds
          WHERE request_id IN (${singleHold.requestId}::uuid, ${multiHold.requestId}::uuid)
        `;
        expect(leasedHolds.every((h) => h.wallet_lease_id !== null)).toBe(true);
        const settledSlow = await Promise.all([
          settleReq(slowEngine, f, singleHold, slowFallbackAcct.id, "100", "0"),
          settleReq(slowEngine, f, multiHold, slowFallbackAcct.id, "600", "0"),
        ]);
        expect(settledSlow.every((r) => r.ok && !r.replayed)).toBe(true);

        const slowCharges = await db<
          { request_id: string; primary_lot_id: string | null; lot_allocations: unknown[] }[]
        >`
          SELECT request_id::text, primary_lot_id::text, lot_allocations FROM public.billing_charges
          WHERE request_id IN (${singleHold.requestId}::uuid, ${multiHold.requestId}::uuid)
        `;
        const singleRow = slowCharges.find((c) => c.request_id === singleHold.requestId)!;
        const multiRow = slowCharges.find((c) => c.request_id === multiHold.requestId)!;
        const expectedMulti = [
          { lot_id: slowLot1.lot_id, amount_atoms: "100", refunded_atoms: "0" },
          { lot_id: slowLot2.lot_id, amount_atoms: "500", refunded_atoms: "0" },
        ];
        expect(singleRow).toMatchObject({ primary_lot_id: slowLot1.lot_id, lot_allocations: [] });
        expect(multiRow).toMatchObject({ primary_lot_id: null, lot_allocations: expectedMulti });
        expect(
          (await queries.getRequestBilling(singleHold.requestId)).charge?.lotAllocations,
        ).toEqual([{ lot_id: slowLot1.lot_id, amount_atoms: "100", refunded_atoms: "0" }]);
        expect(
          (await queries.getRequestBilling(multiHold.requestId)).charge?.lotAllocations,
        ).toEqual(expectedMulti);

        const slowOutbox = await readOutbox(db);
        expect(slowOutbox).toHaveLength(1);
        expect(slowOutbox[0]).toMatchObject({
          kind: "billing.settled_batch",
          payload: {
            version: 2,
            count: 2,
            dict: { accounts: [b64Uuid(slowFallbackAcct.id)], channels: [b64Uuid(f.channelA.id)] },
          },
        });
        expect(
          expandIncomingOutboxEvents(slowOutbox)
            .map((e) => e.request_id)
            .toSorted(),
        ).toEqual([singleHold.requestId, multiHold.requestId].toSorted());
      },
    );
  }));

test("multi-step partial refund, full refund, and positive adjustment on compact primary_lot_id charges preserve conservation and enforce exclusivity constraint", () =>
  withCompactDb(async ({ db, f, expiresAt }) => {
    const queries = createLedgerQueries(db);
    const credit = await fundAccount(f, f.billingAccount.id, "compact-ref");

    const { chargeAId, chargeAReqId, chargeBId, chargeBReqId } = await withEngine(
      db,
      { reservationMode: "leased_fast" },
      async (fastLedger) => {
        await primeLeases(fastLedger, f, f.billingAccount.id, expiresAt);
        const reqA = await acquireReq(fastLedger, f, f.billingAccount.id, expiresAt);
        const reqB = await acquireReq(fastLedger, f, f.billingAccount.id, expiresAt);
        const resA = await settleReq(fastLedger, f, reqA, f.billingAccount.id, "100", "100");
        const resB = await settleReq(fastLedger, f, reqB, f.billingAccount.id, "75", "75");
        if (!resA.ok || !resB.ok) throw new Error("Expected settlement success");
        return {
          chargeAId: resA.charge_id,
          chargeAReqId: reqA.requestId,
          chargeBId: resB.charge_id,
          chargeBReqId: reqB.requestId,
        };
      },
    );

    const readRaw = (id: string) =>
      db<
        {
          primary_lot_id: string | null;
          customer_atoms: string;
          funded_atoms: string;
          debt_atoms: string;
          refunded_atoms: string;
          lot_allocations: unknown[];
        }[]
      >`
        SELECT primary_lot_id::text, customer_atoms::text, funded_atoms::text,
          debt_atoms::text, refunded_atoms::text, lot_allocations
        FROM public.billing_charges WHERE id = ${id}::uuid
      `.then((rows) => rows[0]!);

    expect(await readRaw(chargeAId)).toMatchObject({
      primary_lot_id: credit.lot_id,
      lot_allocations: [],
    });

    const partial = await f.ledger.refundCharge({
      charge_id: chargeAId,
      external_ref: "compact-ref-partial-1",
      amount_atoms: "80",
      reason: "partial refund",
    });
    expect(partial).toMatchObject({
      replayed: false,
      refunded_atoms: "80",
      waived_debt_atoms: "0",
    });
    expect(await readRaw(chargeAId)).toMatchObject({
      primary_lot_id: null,
      refunded_atoms: "80",
      lot_allocations: [{ lot_id: credit.lot_id, amount_atoms: "200", refunded_atoms: "80" }],
    });
    expect((await queries.getRequestBilling(chargeAReqId)).charge?.lotAllocations).toEqual([
      { lot_id: credit.lot_id, amount_atoms: "200", refunded_atoms: "80" },
    ]);

    const rest = await f.ledger.refundCharge({
      charge_id: chargeAId,
      external_ref: "compact-ref-partial-2",
      amount_atoms: "120",
      reason: "remaining refund",
    });
    expect(rest).toMatchObject({ replayed: false, refunded_atoms: "120", waived_debt_atoms: "0" });
    expect(await readRaw(chargeAId)).toMatchObject({
      primary_lot_id: null,
      refunded_atoms: "200",
      lot_allocations: [{ lot_id: credit.lot_id, amount_atoms: "200", refunded_atoms: "200" }],
    });

    expect(await readRaw(chargeBId)).toMatchObject({
      primary_lot_id: credit.lot_id,
      lot_allocations: [],
    });
    const adj = await f.ledger.adjustCharge({
      charge_id: chargeBId,
      external_ref: "compact-pos-adj-1",
      delta_atoms: "50",
      reason: "positive adjustment",
    });
    expect(adj).toMatchObject({ replayed: false, delta_atoms: "50" });
    expect(await readRaw(chargeBId)).toMatchObject({
      primary_lot_id: null,
      customer_atoms: "200",
      funded_atoms: "200",
      debt_atoms: "0",
      lot_allocations: [{ lot_id: credit.lot_id, amount_atoms: "200", refunded_atoms: "0" }],
    });
    expect((await queries.getRequestBilling(chargeBReqId)).charge?.lotAllocations).toEqual([
      { lot_id: credit.lot_id, amount_atoms: "200", refunded_atoms: "0" },
    ]);

    await expect(
      db`UPDATE public.billing_charges SET primary_lot_id = ${credit.lot_id}::uuid WHERE id = ${chargeAId}::uuid`,
    ).rejects.toMatchObject({ errno: "23514" });
    await expect(
      db`INSERT INTO public.billing_charges (id, request_id, billing_account_id, wallet_id, model, operation, currency, usage_digest, customer_atoms, funded_atoms, primary_lot_id, lot_allocations, outcome)
        VALUES (${crypto.randomUUID()}::uuid, ${crypto.randomUUID()}::uuid, ${f.billingAccount.id}::uuid, ${credit.wallet_id}::uuid, 'gpt-4o', 'chat', 'PTS', ${"0".repeat(64)}, 100, 100, ${credit.lot_id}::uuid, ${[{ lot_id: credit.lot_id, amount_atoms: "100", refunded_atoms: "0" }]}::jsonb, 'SETTLED')`,
    ).rejects.toMatchObject({ errno: "23514" });
  }));

test("open_settled_delivery_review and conversation-delivery reconstruct lot allocations from primary_lot_id on holdless compact charges", () =>
  withCompactDb(async ({ db, f, expiresAt }) => {
    const credit = await fundAccount(f, f.billingAccount.id, "compact-review");

    const { rpcReqId, tsReqId } = await withEngine(
      db,
      { reservationMode: "leased_fast" },
      async (fastLedger) => {
        await primeLeases(fastLedger, f, f.billingAccount.id, expiresAt);
        const r1 = await acquireReq(fastLedger, f, f.billingAccount.id, expiresAt);
        const r2 = await acquireReq(fastLedger, f, f.billingAccount.id, expiresAt);
        expect(await settleReq(fastLedger, f, r1, f.billingAccount.id, "60", "60")).toMatchObject({
          ok: true,
          customer_atoms: "120",
        });
        expect(await settleReq(fastLedger, f, r2, f.billingAccount.id, "70", "70")).toMatchObject({
          ok: true,
          customer_atoms: "140",
        });
        return { rpcReqId: r1.requestId, tsReqId: r2.requestId };
      },
    );

    expect(
      await db`
        SELECT count(*)::int AS n FROM public.billing_holds
        WHERE request_id IN (${rpcReqId}::uuid, ${tsReqId}::uuid)
      `,
    ).toEqual([{ n: 0 }]);

    const readReviewHold = (requestId: string) =>
      db<{ state: string; lot_allocations: unknown[]; delivery_review: Record<string, unknown> }[]>`
        SELECT state, lot_allocations, delivery_review
        FROM public.billing_holds WHERE request_id = ${requestId}::uuid
      `.then((rows) => rows[0]);

    const [rpcRes] = await db<{ opened: boolean }[]>`
      SELECT public.open_settled_delivery_review(${rpcReqId}::uuid, '{"reason":"UNCONFIRMED"}'::jsonb) AS opened
    `;
    expect(rpcRes?.opened).toBe(true);
    expect(await readReviewHold(rpcReqId)).toEqual({
      state: "SETTLED",
      lot_allocations: [{ lot_id: credit.lot_id, amount_atoms: "120" }],
      delivery_review: { reason: "UNCONFIRMED" },
    });

    const tsRes = await db.begin((tx) =>
      markSettledHoldDeliveryReview(tx, tsReqId, "NO_OUTPUT", false),
    );
    expect(tsRes).toEqual({ marked: true, resync: false });
    expect(await readReviewHold(tsReqId)).toEqual({
      state: "SETTLED",
      lot_allocations: [{ lot_id: credit.lot_id, amount_atoms: "140" }],
      delivery_review: { reason: "NO_OUTPUT" },
    });
  }));

test("exportLedgerArchive and verifyLedgerArchive emit normalized lotAllocations for compact primary_lot_id charges", () =>
  withCompactDb(async ({ db, f, expiresAt }) => {
    const credit = await fundAccount(f, f.billingAccount.id, "compact-archive");

    const chargeId = await withEngine(
      db,
      { reservationMode: "leased_fast" },
      async (fastLedger) => {
        await primeLeases(fastLedger, f, f.billingAccount.id, expiresAt);
        const req = await acquireReq(fastLedger, f, f.billingAccount.id, expiresAt);
        const res = await settleReq(fastLedger, f, req, f.billingAccount.id, "60", "60");
        if (!res.ok) throw new Error("Expected settlement success");
        return res.charge_id;
      },
    );

    const [raw] = await db<{ primary_lot_id: string | null; lot_allocations: unknown[] }[]>`
      SELECT primary_lot_id::text, lot_allocations FROM public.billing_charges WHERE id = ${chargeId}::uuid
    `;
    expect(raw).toEqual({ primary_lot_id: credit.lot_id, lot_allocations: [] });

    const archiveDir = new URL(
      `../../.local/compact-archive-${crypto.randomUUID()}/`,
      import.meta.url,
    ).pathname;
    try {
      const month = new Date().toISOString().slice(0, 7);
      const manifestPath = await exportLedgerArchive(db, month, archiveDir);
      const verified = await verifyLedgerArchive(manifestPath);
      const chargesFile = verified.files.find((entry) => entry.kind === "charges")!;
      const bytes = new Uint8Array(
        await Bun.file(`${archiveDir}/${chargesFile.file}`).arrayBuffer(),
      );
      const rows = gunzipSync(bytes)
        .toString("utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const archived = rows.find((row) => row.id === chargeId);
      expect(archived).toBeDefined();
      expect(archived?.lotAllocations).toEqual([
        { lot_id: credit.lot_id, amount_atoms: "120", refunded_atoms: "0" },
      ]);
      expect("primaryLotId" in (archived ?? {})).toBe(false);
      expect(archived?.fundedAtoms).toBe("120");
      expect(archived?.customerAtoms).toBe("120");
    } finally {
      await rm(archiveDir, { recursive: true, force: true });
    }
  }));

test("commit_leased_fast_batch with OUTBOX_COALESCING_MODE=batch emits v2 payload >= 45% smaller than v1 and expands losslessly across multi-account and nullable fields", () =>
  withCompactDb(async ({ db, f, expiresAt }) => {
    const shardOf = async (id: string) =>
      (await db<{ shard: number }[]>`SELECT public.outbox_shard(${id}::uuid)::int AS shard`)[0]!
        .shard;

    const acct1Id = f.billingAccount.id;
    const lane1 = walletLane(acct1Id);
    const shard1 = await shardOf(acct1Id);
    let acct2Id = "";
    for (let i = 0; i < 1024; i++) {
      const candidate = crypto.randomUUID();
      if (walletLane(candidate) !== lane1) continue;
      if ((await shardOf(candidate)) === shard1) {
        acct2Id = candidate;
        break;
      }
    }
    expect(acct2Id).not.toBe("");
    await f.catalog.upsertBillingAccount({
      id: acct2Id,
      name: "v2-same-shard-acct2",
      currency: "PTS",
      rpm: 10000,
      tpm: 10000000,
      concurrency: 1000,
    });
    await fundAccount(f, acct1Id, "v2-acct1", "10000000", "10000000");
    await f.ledger.creditWallet({
      billing_account_id: acct2Id,
      currency: "PTS",
      external_ref: "v2-acct2-cash",
      amount_atoms: "10000000",
      kind: "CASH",
    });

    const addKey = (acct: string, tag: string) =>
      f.catalog.upsertApiKey({
        billing_account_id: acct,
        name: `v2-${tag}`,
        verifier: `v2-ver-${tag}`,
        prefix: `stg_${tag}`,
      });
    const key1 = await addKey(acct1Id, "k1");
    const key2 = await addKey(acct2Id, "k2");
    const override1 = await f.catalog.upsertPricingOverride({
      billing_account_id: acct1Id,
      model_name: "gpt-4o",
      operation: "chat",
      override_kind: "MULTIPLIER",
      multiplier_numerator: "1",
      multiplier_denominator: "1",
    });

    await withEngine(
      db,
      { reservationMode: "leased_fast", outboxCoalescingMode: "batch", batchWindowMs: 25 },
      async (fastLedger) => {
        await primeLeases(fastLedger, f, acct1Id, expiresAt);
        await primeLeases(fastLedger, f, acct2Id, expiresAt);
        await db`DELETE FROM public.outbox_events`;

        const mkSpecs = (
          acct: string,
          apiKeyId: string | null,
          overrideId: string | null,
          baseIn: number,
          outT: string,
        ) =>
          Array.from({ length: 4 }, (_, i) => ({
            acct,
            apiKeyId,
            overrideId,
            inT: String(baseIn + i),
            outT,
          }));
        const specs = [
          ...mkSpecs(acct1Id, key1.id, override1.id, 40, "20"),
          ...mkSpecs(acct1Id, key1.id, null, 50, "25"),
          ...mkSpecs(acct2Id, null, null, 60, "30"),
          ...mkSpecs(acct2Id, key2.id, null, 70, "35"),
        ];

        const acquired = await Promise.all(
          specs.map((s) =>
            acquireReq(fastLedger, f, s.acct, expiresAt, {
              api_key_id: s.apiKeyId,
              pricing_override_id: s.overrideId,
            }),
          ),
        );
        expect(acquired.every((a) => a.res.ok && !a.res.replayed)).toBe(true);
        expect(
          await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ANY(${acquired.map((a) => a.requestId)}::uuid[])`,
        ).toEqual([{ n: 0 }]);

        const settled = await Promise.all(
          specs.map((s, idx) =>
            settleReq(fastLedger, f, acquired[idx]!, s.acct, s.inT, s.outT, {
              api_key_id: s.apiKeyId,
              pricing_override_id: s.overrideId,
            }),
          ),
        );
        expect(settled.every((r) => r.ok && !r.replayed)).toBe(true);

        const events = await readOutbox(db);
        expect(events).toHaveLength(1);
        const batch = events[0]!;
        expect(batch).toMatchObject({
          kind: "billing.settled_batch",
          shard: shard1,
          request_id: null,
          payload: {
            version: 2,
            count: 16,
            dict: { channels: [b64Uuid(f.channelA.id)] },
          },
        });
        expect(batch.payload.dict.accounts).toHaveLength(2);
        expect(batch.payload.dict.accounts).toEqual(
          expect.arrayContaining([b64Uuid(acct1Id), b64Uuid(acct2Id)]),
        );
        expect(batch.payload.dict.keys).toEqual(
          expect.arrayContaining([null, b64Uuid(key1.id), b64Uuid(key2.id)]),
        );
        expect(batch.payload.dict.overrides).toEqual(
          expect.arrayContaining([null, b64Uuid(override1.id)]),
        );
        expect(Array.isArray(batch.payload.dict.usages)).toBe(true);
        expect(
          batch.payload.rows.every(
            (r) =>
              [0, 1, 2, 3].every((k) => typeof r[k] === "string" && r[k].length === 22) &&
              typeof r[12] === "number" &&
              Number.isSafeInteger(r[12]),
          ),
        ).toBe(true);

        const expanded = expandIncomingOutboxEvents([batch]);
        expect(expanded).toHaveLength(16);
        const equivalentV1 = {
          version: 1,
          count: expanded.length,
          items: expanded.map((ev) => ev.payload),
        };
        const [sizes] = await db<{ v1_bytes: number; v2_bytes: number }[]>`
          SELECT octet_length(${JSON.stringify(equivalentV1)}::jsonb::text)::int AS v1_bytes, ${batch.payload_bytes}::int AS v2_bytes`;
        expect(sizes!.v2_bytes).toBeLessThanOrEqual(Math.floor(sizes!.v1_bytes * 0.55));

        const dbCharges = await db<Record<string, unknown>[]>`
          SELECT id::text, request_id::text, billing_account_id::text, api_key_id::text, pricing_override_id::text,
            selected_attempt_id::text, channel_id::text, usage, customer_atoms::text, supplier_cost_atoms::text
          FROM public.billing_charges WHERE request_id = ANY(${acquired.map((a) => a.requestId)}::uuid[])`;
        expect(dbCharges).toHaveLength(16);
        for (const ch of dbCharges) {
          const match = expanded.find((e) => e.request_id === ch.request_id);
          expect(match).toMatchObject({
            kind: "billing.settled",
            billing_account_id: ch.billing_account_id,
            payload: {
              charge_id: ch.id,
              request_id: ch.request_id,
              billing_account_id: ch.billing_account_id,
              api_key_id: ch.api_key_id,
              attempt_id: ch.selected_attempt_id,
              channel_id: ch.channel_id,
              model: "gpt-4o",
              operation: "chat",
              currency: "PTS",
              pricing_override_id: ch.pricing_override_id,
              usage: ch.usage,
              customer_atoms: ch.customer_atoms,
              funded_atoms: ch.customer_atoms,
              debt_atoms: "0",
              supplier_cost_atoms: ch.supplier_cost_atoms,
              outcome: "SETTLED",
            },
          });
        }
      },
    );
  }));
