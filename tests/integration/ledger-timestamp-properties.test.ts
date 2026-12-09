import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { createLedgerQueries, getApiKeySpend, type CommitTerminalInput } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;

const BASE = Date.UTC(2026, 0, 15, 12, 0, 0);
const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

async function seedKey(f: Fixture, label: string) {
  const account = await f.catalog.upsertBillingAccount({
    name: `timestamp-${label}`,
    currency: "PTS",
    rpm: 10000,
    tpm: 10000000,
    concurrency: 1000,
  });
  const key = await f.catalog.upsertApiKey({
    billing_account_id: account.id,
    name: `timestamp-${label}`,
    verifier: `v-timestamp-${label}`,
    prefix: "stg_timestamp",
    spend_limit_atoms: "1000",
  });
  await f.ledger.creditWallet({
    billing_account_id: account.id,
    currency: "PTS",
    external_ref: `timestamp-${label}`,
    amount_atoms: "1000",
    kind: "CASH",
  });
  return { account, key };
}

async function hold(
  f: Fixture,
  billingAccountId: string,
  apiKeyId: string | null,
  customerAtoms: string,
) {
  const requestId = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  const result = await f.ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: billingAccountId,
    api_key_id: apiKeyId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "timestamp",
    customer_atoms: customerAtoms,
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: "100",
    expires_at: new Date(Date.now() + 600_000).toISOString(),
  });
  expect(result).toMatchObject({ ok: true, held_atoms: customerAtoms });
  return { requestId, attemptId };
}

async function settle(
  f: Fixture,
  entry: { requestId: string; attemptId: string },
  inputTokens: string,
): Promise<string> {
  const input: CommitTerminalInput = {
    request_id: entry.requestId,
    selected_attempt_id: entry.attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: inputTokens, output_tokens: "0" },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
  };
  const result = await f.ledger.commitTerminal(input);
  if (!result.ok) throw new Error(`Settlement failed: ${result.code}`);
  expect(result.customer_atoms).toBe(inputTokens);
  return result.charge_id!;
}

async function placeInTime(
  db: SQL,
  entry: { requestId: string; keyId: string },
  holdOffset: number,
  windowOffset: number,
) {
  await db`
    UPDATE public.billing_holds SET created_at = ${at(holdOffset)}::timestamptz
    WHERE request_id = ${entry.requestId}
  `;
  await db`
    UPDATE public.api_keys SET spend_window_start = ${at(windowOffset)}::timestamptz
    WHERE id = ${entry.keyId}
  `;
}

const WINDOW_CASES = [
  { name: "before the reset in the same second", holdOffset: 100, windowOffset: 900, counted: 0 },
  { name: "1 ms before the reset", holdOffset: 499, windowOffset: 500, counted: 0 },
  { name: "at the reset", holdOffset: 500, windowOffset: 500, counted: 40 },
  { name: "1 ms after the reset", holdOffset: 501, windowOffset: 500, counted: 40 },
  { name: "in an earlier second", holdOffset: -5000, windowOffset: 500, counted: 0 },
];

test("symptom: a Key window miscounts a settled hold created milliseconds before or after a reset", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const spent: Record<string, string | undefined> = {};
    for (const [index, c] of WINDOW_CASES.entries()) {
      const { account, key } = await seedKey(f, `settle-${index}`);
      const entry = await hold(f, account.id, key.id, "100");
      await placeInTime(
        db,
        { requestId: entry.requestId, keyId: key.id },
        c.holdOffset,
        c.windowOffset,
      );
      await settle(f, entry, "40");
      spent[c.name] = (await getApiKeySpend(db, key.id))?.spent_atoms;
    }
    expect(spent).toEqual(Object.fromEntries(WINDOW_CASES.map((c) => [c.name, String(c.counted)])));
  }));

test("symptom: a refund or adjustment changes a Key window that never counted the original charge", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const spent: Record<string, (string | undefined)[]> = {};
    for (const [index, c] of WINDOW_CASES.entries()) {
      const { account, key } = await seedKey(f, `refund-${index}`);
      const original = await hold(f, account.id, key.id, "100");
      await placeInTime(
        db,
        { requestId: original.requestId, keyId: key.id },
        c.holdOffset,
        c.windowOffset,
      );
      const chargeId = await settle(f, original, "40");
      await settle(f, await hold(f, account.id, key.id, "100"), "70");
      const afterSettle = (await getApiKeySpend(db, key.id))?.spent_atoms;
      await f.ledger.adjustCharge({
        charge_id: chargeId,
        external_ref: `adjust-${index}`,
        delta_atoms: "5",
        reason: "test",
      });
      const afterAdjust = (await getApiKeySpend(db, key.id))?.spent_atoms;
      await f.ledger.refundCharge({
        charge_id: chargeId,
        external_ref: `refund-${index}`,
        amount_atoms: "30",
        reason: "test",
      });
      const afterRefund = (await getApiKeySpend(db, key.id))?.spent_atoms;
      spent[c.name] = [afterSettle, afterAdjust, afterRefund];
    }
    expect(spent).toEqual(
      Object.fromEntries(
        WINDOW_CASES.map((c) => [c.name, c.counted ? ["110", "115", "85"] : ["70", "70", "70"]]),
      ),
    );
  }));

const LOT_OFFSETS = [900, 100, 750, 300, 600, 450];

test.each([
  { rule: "expiry", column: "expires_at", base: Date.UTC(2099, 0, 1) },
  { rule: "creation", column: "created_at", base: BASE },
] as const)(
  "symptom: lots that differ only by milliseconds are spent out of $rule order",
  ({ rule, column, base }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { account } = await seedKey(f, `lot-${rule}`);
      for (const offset of LOT_OFFSETS) {
        await f.ledger.creditWallet({
          billing_account_id: account.id,
          currency: "PTS",
          external_ref: `lot-${offset}`,
          amount_atoms: "50",
          kind: "GRANT",
          expires_at: null,
        });
        await db`
          UPDATE public.wallet_lots
          SET ${db(column)} = ${new Date(base + offset).toISOString()}::timestamptz
          WHERE external_ref = ${`lot-${offset}`}
        `;
      }
      const order: string[] = [];
      for (let spent = 1; spent <= LOT_OFFSETS.length; spent++) {
        await settle(f, await hold(f, account.id, null, "50"), "50");
        const rows = await db<{ external_ref: string }[]>`
          SELECT external_ref FROM public.wallet_lots
          WHERE external_ref LIKE 'lot-%' AND spent_atoms = 50
            AND external_ref <> ALL(${order}::text[])
        `;
        expect(rows).toHaveLength(1);
        order.push(rows[0]!.external_ref);
      }
      expect(order).toEqual(["lot-100", "lot-300", "lot-450", "lot-600", "lot-750", "lot-900"]);
    }),
);

test.each(["UTC", "Asia/Shanghai", "Asia/Kolkata", "America/St_Johns", "Pacific/Chatham"])(
  "property: ledger preserves PostgreSQL charge, hold, and entry instants in %s",
  (timezone) =>
    withLedgerDb(async (db) => {
      const previousTz = process.env.TZ;
      process.env.TZ = timezone;
      try {
        const f = await seedFixture(db);
        const { account } = await seedKey(f, "tz-roundtrip");
        const entry = await hold(f, account.id, null, "100");
        const chargeId = await settle(f, entry, "40");

        const [rawCharge] = await db<{ created_at: Date }[]>`
        SELECT created_at FROM public.billing_charges WHERE id = ${chargeId}
      `;
        const [rawHold] = await db<{ created_at: Date; expires_at: Date }[]>`
        SELECT created_at, expires_at FROM public.billing_holds WHERE request_id = ${entry.requestId}
      `;
        const rawEntries = await db<{ journal_id: string; ordinal: number; created_at: Date }[]>`
        SELECT journal_id, ordinal, created_at FROM public.ledger_entries WHERE request_id = ${entry.requestId}
      `;
        const expectedChargeIso = rawCharge!.created_at.toISOString();
        const expectedHoldIso = rawHold!.created_at.toISOString();
        const expectedExpiresIso = rawHold!.expires_at.toISOString();
        const expectedEntryByKey = new Map(
          rawEntries.map((row) => [
            `${row.journal_id}:${row.ordinal}`,
            row.created_at.toISOString(),
          ]),
        );

        const queries = createLedgerQueries(db);
        const [chargesRes, holdsRes, entriesRes, detail, walletSnap, fundingRes] =
          await Promise.all([
            queries.listCharges({ request_id: entry.requestId }),
            queries.listHolds({ billing_account_id: account.id }),
            queries.listLedgerEntries({ request_id: entry.requestId }),
            queries.getRequestBilling(entry.requestId),
            f.ledger.getWalletWithLots(account.id, "PTS"),
            queries.listFundingOperations({ billing_account_id: account.id }),
          ]);

        const rawLots = await db<{ id: string; created_at: Date; expires_at: Date | null }[]>`
          SELECT id::text AS id, created_at, expires_at
          FROM public.wallet_lots
          WHERE wallet_id = ${walletSnap!.id}::uuid
        `;
        const rawFunding = await db<{ id: string; created_at: Date }[]>`
          SELECT id::text AS id, created_at
          FROM public.funding_operations
          WHERE entity_id = ${walletSnap!.id}::uuid
        `;

        expect(chargesRes.items).toHaveLength(1);
        expect(chargesRes.items[0]!.createdAt).toBe(expectedChargeIso);
        expect(holdsRes.items).toHaveLength(1);
        expect(holdsRes.items[0]!.createdAt).toBe(expectedHoldIso);
        expect(holdsRes.items[0]!.expiresAt).toBe(expectedExpiresIso);
        expect(entriesRes.items.length).toBeGreaterThan(0);
        for (const row of entriesRes.items) {
          const expected = expectedEntryByKey.get(`${row.journalId}:${row.ordinal}`);
          expect(expected).toBeDefined();
          expect(row.createdAt).toBe(expected!);
        }
        expect(detail.hold!.createdAt).toBe(expectedHoldIso);
        expect(detail.charge!.createdAt).toBe(expectedChargeIso);
        expect(walletSnap!.lots.length).toBeGreaterThan(0);
        const rawLotById = new Map(rawLots.map((row) => [row.id, row]));
        for (const lot of walletSnap!.lots) {
          const raw = rawLotById.get(lot.id);
          expect(raw).toBeDefined();
          expect(lot.created_at).toBe(raw!.created_at.toISOString());
          expect(lot.expires_at).toBe(raw!.expires_at?.toISOString() ?? null);
        }
        expect(fundingRes.items.length).toBeGreaterThan(0);
        const rawFundingById = new Map(
          rawFunding.map((row) => [row.id, row.created_at.toISOString()]),
        );
        for (const op of fundingRes.items) {
          expect(op.created_at).toBe(rawFundingById.get(op.id)!);
        }
      } finally {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
      }
    }),
);
