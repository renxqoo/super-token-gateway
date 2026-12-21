import { expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  fastUuid,
  type AcquireHoldInput,
  type CommitTerminalInput,
  type LedgerOptions,
} from "@gateway/ledger";
import {
  callLeasedCommitRpc,
  createSupplierLeaseRow,
  createWalletLeaseRow,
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

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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

function holdInput(
  f: Fixture,
  acctId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
): AcquireHoldInput {
  return {
    request_id: overrides.request_id ?? fastUuid(),
    billing_account_id: acctId,
    api_key_id: null,
    currency: "PTS",
    customer_atoms: overrides.customer_atoms ?? "100",
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: overrides.supplier_atoms ?? "50",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "fp-r4",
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
): CommitTerminalInput {
  return {
    request_id: requestId,
    billing_account_id: acctId,
    selected_attempt_id: attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: "100", output_tokens: "0" },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_currency: "USD",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_basis: "PROVIDER_USAGE",
  };
}

test("R4 Finding 1: direct settlement, TS leased fallback, and supplier attempt resolution emit UUIDv7 supplier_journal_id for BRIN monotonicity", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: acctId,
      currency: "PTS",
      external_ref: "r4-lot-1",
      amount_atoms: "150",
      kind: "CASH",
    });
    await f.ledger.creditWallet({
      billing_account_id: acctId,
      currency: "PTS",
      external_ref: "r4-lot-2",
      amount_atoms: "10000",
      kind: "CASH",
    });
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: "r4-sup",
      amount_atoms: "10000",
    });
    const engine = makeEngine(db, { reservationMode: "strict", batchWindowMs: 5 });
    const exp = new Date(Date.now() + 60_000).toISOString();

    const directReq = fastUuid();
    const directAtt = fastUuid();
    expect(
      (
        await engine.acquireHold(
          holdInput(f, acctId, exp, { request_id: directReq, attempt_id: directAtt }),
        )
      ).ok,
    ).toBe(true);
    expect(await engine.markUnknown(directReq)).toBe(true);
    const directCommit = await engine.commitTerminal(commitInput(f, acctId, directReq, directAtt));
    expect(directCommit.ok).toBe(true);

    const [directCharge] = await db<
      { id: string; customer_journal_id: string; supplier_journal_id: string }[]
    >`SELECT id::text, customer_journal_id::text, supplier_journal_id::text FROM public.billing_charges WHERE request_id = ${directReq}::uuid`;
    expect(directCharge!.id).toMatch(UUID_V7_RE);
    expect(directCharge!.customer_journal_id).toMatch(UUID_V7_RE);
    expect(directCharge!.supplier_journal_id).toMatch(UUID_V7_RE);

    const resolveReq = fastUuid();
    const resolveAtt = fastUuid();
    expect(
      (
        await engine.acquireHold(
          holdInput(f, acctId, exp, { request_id: resolveReq, attempt_id: resolveAtt }),
        )
      ).ok,
    ).toBe(true);
    expect(await engine.markUnknown(resolveReq)).toBe(true);
    const resAttempt = await engine.resolveSupplierAttempt({
      request_id: resolveReq,
      attempt_id: resolveAtt,
      action: "SETTLE",
      supplier_cost_atoms: "50",
      evidence_ref: "ev-r4-uuidv7",
      reason: "verify uuidv7",
      actor: "test",
    });
    expect(resAttempt).toEqual({ ok: true, replayed: false, state: "SETTLED" });
    const [resJournal] = await db<{ journal_id: string }[]>`
      SELECT journal_id::text FROM public.ledger_entries
      WHERE reference = ${`supplier_attempt_resolution:${resolveAtt}`} LIMIT 1`;
    expect(resJournal!.journal_id).toMatch(UUID_V7_RE);
    const resolveCommit = await engine.commitTerminal(
      commitInput(f, acctId, resolveReq, resolveAtt),
    );
    expect(resolveCommit.ok).toBe(true);
    const [resolvedCharge] = await db<{ supplier_journal_id: string }[]>`
      SELECT supplier_journal_id::text FROM public.billing_charges WHERE request_id = ${resolveReq}::uuid`;
    expect(resolvedCharge!.supplier_journal_id).toBe(resJournal!.journal_id);

    const fbAcct = await f.catalog.upsertBillingAccount({
      name: "r4-fb-acct",
      currency: "PTS",
      rpm: 10000,
      tpm: 10000000,
      concurrency: 1000,
    });
    await f.ledger.creditWallet({
      billing_account_id: fbAcct.id,
      currency: "PTS",
      external_ref: "r4-fb-lot-1",
      amount_atoms: "250",
      kind: "CASH",
    });
    await f.ledger.creditWallet({
      billing_account_id: fbAcct.id,
      currency: "PTS",
      external_ref: "r4-fb-lot-2",
      amount_atoms: "10000",
      kind: "CASH",
    });
    const warmIds = Array.from({ length: 4 }, () => fastUuid());
    const warmRes = await Promise.all(
      warmIds.map((id) =>
        engine.acquireHold(
          holdInput(f, fbAcct.id, exp, {
            request_id: id,
            attempt_id: fastUuid(),
            customer_atoms: "10",
          }),
        ),
      ),
    );
    expect(warmRes.every((r) => r.ok)).toBe(true);
    expect((await Promise.all(warmIds.map((id) => engine.releaseHold(id)))).every(Boolean)).toBe(
      true,
    );
    const fbReq1 = fastUuid();
    const fbAtt1 = fastUuid();
    const fbReq2 = fastUuid();
    const fbAtt2 = fastUuid();
    const [h1, h2] = await Promise.all([
      engine.acquireHold(holdInput(f, fbAcct.id, exp, { request_id: fbReq1, attempt_id: fbAtt1 })),
      engine.acquireHold(holdInput(f, fbAcct.id, exp, { request_id: fbReq2, attempt_id: fbAtt2 })),
    ]);
    expect(h1.ok && h2.ok).toBe(true);
    const [wlCheck] = await db<{ lot_count: number }[]>`
      SELECT jsonb_array_length(wl.lot_allocations)::int AS lot_count
      FROM public.wallet_leases wl
      JOIN public.wallets w ON w.id = wl.wallet_id
      WHERE w.billing_account_id = ${fbAcct.id}::uuid AND wl.state = 'ACTIVE'`;
    expect(wlCheck?.lot_count).toBe(2);
    const [c1, c2] = await Promise.all([
      engine.commitTerminal(commitInput(f, fbAcct.id, fbReq1, fbAtt1)),
      engine.commitTerminal(commitInput(f, fbAcct.id, fbReq2, fbAtt2)),
    ]);
    expect(c1.ok && c2.ok).toBe(true);
    const fbCharges = await db<
      { customer_journal_id: string; supplier_journal_id: string }[]
    >`SELECT customer_journal_id::text, supplier_journal_id::text FROM public.billing_charges WHERE request_id = ANY(${[fbReq1, fbReq2]}::uuid[])`;
    expect(fbCharges).toHaveLength(2);
    for (const row of fbCharges) {
      expect(row.customer_journal_id).toMatch(UUID_V7_RE);
      expect(row.supplier_journal_id).toMatch(UUID_V7_RE);
    }
    const [fbSupRef] = await db<{ reference: string }[]>`
      SELECT reference FROM public.ledger_entries
      WHERE journal_id = ${fbCharges[0]!.supplier_journal_id}::uuid AND ordinal = 0`;
    expect(fbSupRef!.reference).toBe(`supplier_cost_batch:${fbCharges[0]!.supplier_journal_id}`);

    await engine.drain();
    await f.ledger.drain();
    const now = new Date(Date.now() + 120_000).toISOString();
    await db`UPDATE public.wallet_leases SET expires_at = ${now}::timestamptz - interval '10 minutes' WHERE state = 'ACTIVE'`;
    await db`UPDATE public.supplier_leases SET expires_at = ${now}::timestamptz - interval '10 minutes' WHERE state = 'ACTIVE'`;
    await f.ledger.sweepExpiredLeases();
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});

test("R4 Finding 2: commit_leased_fast_batch rejects unknown sibling supplier_holds state and NULL lease or atom inputs", async () => {
  await withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const acctId = f.billingAccount.id;
    const credit = await f.ledger.creditWallet({
      billing_account_id: acctId,
      currency: "PTS",
      external_ref: "r4-f2-lot",
      amount_atoms: "100000",
      kind: "CASH",
    });
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: "r4-f2-sup",
      amount_atoms: "100000",
    });
    const key = await f.catalog.upsertApiKey({
      billing_account_id: acctId,
      name: "k-r4-f2",
      verifier: "v-r4-f2",
      prefix: "stg_r4f2",
      spend_limit_atoms: "10000",
      spend_limit_window: "DAILY",
    });
    const expires = new Date(Date.now() + 60_000).toISOString();
    const nodeId = "node-r4-f2";
    const wlId = await createWalletLeaseRow(
      db,
      nodeId,
      credit.wallet_id,
      credit.lot_id,
      "5000",
      expires,
    );
    const slId = await createSupplierLeaseRow(db, nodeId, f.accountA.id, "5000", expires);
    const klId = fastUuid();
    await db`UPDATE public.api_keys SET reserved_atoms = 5000::numeric WHERE id = ${key.id}::uuid`;
    await db`
      INSERT INTO public.api_key_leases (id, node_id, api_key_id, billing_account_id, spend_limit_window, window_start, window_expires_at, remaining_atoms, spent_atoms, state, expires_at)
      VALUES (${klId}::uuid, ${nodeId}, ${key.id}::uuid, ${acctId}::uuid, 'DAILY', now() - interval '1 minute', now() + interval '1 day', 5000::numeric, 0, 'ACTIVE', ${expires}::timestamptz)`;

    const base = {
      f,
      acctId,
      walletId: credit.wallet_id,
      nodeId,
      expires,
      wlId,
      slId,
      apiKeyId: key.id,
      klId,
      custAtoms: "100",
      supAtoms: "50",
    };
    const siblingId = fastUuid();

    await db`
      INSERT INTO public.billing_holds (
        request_id, billing_account_id, wallet_id, operation, model, fingerprint,
        held_atoms, credit_atoms, lot_allocations, supplier_holds,
        wallet_lease_id, supplier_lease_id, state, expires_at
      ) VALUES (
        ${siblingId}::uuid, ${acctId}::uuid, ${credit.wallet_id}::uuid, 'chat', 'gpt-4o', 'fp-r4-bogus',
        0, 0, '[]'::jsonb, '[{"state":"BOGUS","held_atoms":"1"}]'::jsonb,
        ${wlId}::uuid, ${slId}::uuid, 'HELD', ${expires}::timestamptz
      )`;
    expect((await callLeasedCommitRpc(db, "commit_leased_fast_batch", base))[0]!.res.fast).toBe(
      false,
    );

    await db`
      UPDATE public.billing_holds
      SET supplier_holds = '[{"state":"SETTLED","held_atoms":"1"},{"state":"BOGUS","held_atoms":"1"}]'::jsonb
      WHERE request_id = ${siblingId}::uuid`;
    expect((await callLeasedCommitRpc(db, "commit_leased_fast_batch", base))[0]!.res.fast).toBe(
      false,
    );

    await db`
      UPDATE public.billing_holds
      SET supplier_holds = '[{"state":"SETTLED","held_atoms":"1"}]'::jsonb
      WHERE request_id = ${siblingId}::uuid`;
    expect((await callLeasedCommitRpc(db, "commit_leased_fast_batch", base))[0]!.res.fast).toBe(
      true,
    );

    const [nullLeaseRes] = await db<{ res: { fast: boolean } }[]>`
      SELECT public.commit_leased_fast_batch(
        ARRAY[${fastUuid()}::uuid], ARRAY[${fastUuid()}::uuid], ARRAY[${fastUuid()}::uuid],
        ARRAY[${acctId}::uuid], ARRAY[${credit.wallet_id}::uuid], ARRAY[NULL::uuid],
        ARRAY[NULL::uuid], ARRAY[NULL::numeric], ARRAY[NULL::numeric],
        ARRAY[NULL::uuid], ARRAY[${slId}::uuid],
        ARRAY[${fastUuid()}::uuid], ARRAY[${f.channelA.id}::uuid],
        ARRAY['gpt-4o'], ARRAY['chat'], ARRAY['PTS'],
        ARRAY[${f.flatBillingPrice.id}::uuid], ARRAY[${f.costPrice.id}::uuid],
        ARRAY['{}'], ARRAY['00'], ARRAY[10::numeric], ARRAY[5::numeric],
        ARRAY['USD'], ARRAY['[]'], ARRAY['CHARGE_CUSTOMER'],
        now() + interval '60 seconds', now() + interval '30 seconds', now(), false, ARRAY[false], ARRAY[NULL::uuid]
      ) AS res`;
    expect(nullLeaseRes!.res.fast).toBe(false);

    const [nullAtomRes] = await db<{ res: { fast: boolean } }[]>`
      SELECT public.commit_leased_batch(
        ARRAY[${fastUuid()}::uuid], ARRAY[${fastUuid()}::uuid], ARRAY[${fastUuid()}::uuid],
        ARRAY[${acctId}::uuid], ARRAY[${credit.wallet_id}::uuid], ARRAY[NULL::uuid],
        ARRAY[NULL::uuid], ARRAY[NULL::numeric], ARRAY[NULL::numeric],
        ARRAY[${wlId}::uuid], ARRAY[${slId}::uuid],
        ARRAY[${fastUuid()}::uuid], ARRAY[${f.channelA.id}::uuid],
        ARRAY['gpt-4o'], ARRAY['chat'], ARRAY['PTS'],
        ARRAY[${f.flatBillingPrice.id}::uuid], ARRAY[${f.costPrice.id}::uuid],
        ARRAY['{}'], ARRAY['00'], ARRAY[NULL::numeric], ARRAY[5::numeric],
        ARRAY['USD'], ARRAY['[]'], ARRAY['CHARGE_CUSTOMER'],
        now() + interval '60 seconds', now() + interval '30 seconds', now(), false, ARRAY[false], ARRAY[NULL::uuid]
      ) AS res`;
    expect(nullAtomRes!.res.fast).toBe(false);

    await db`DELETE FROM public.billing_holds WHERE request_id = ${siblingId}::uuid`;
    await db`UPDATE public.api_key_leases SET expires_at = now() - interval '1 second' WHERE id = ${klId}::uuid`;
    await db`UPDATE public.wallet_leases SET expires_at = now() - interval '1 second' WHERE id = ${wlId}::uuid`;
    await db`UPDATE public.supplier_leases SET expires_at = now() - interval '1 second' WHERE id = ${slId}::uuid`;
    await f.ledger.sweepExpiredLeases(10);
    await f.ledger.drain();
    expect(await f.ledger.auditConservation()).toEqual(CONSERVATION_CLEAN);
  });
});
