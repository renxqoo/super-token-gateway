import { expect, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import {
  createLedgerEngine,
  getApiKeySpend,
  type AcquireHoldInput,
  type CommitTerminalInput,
} from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type Ledger = Fixture["ledger"];
type Account = { id: string };
type Hold = { requestId: string; attemptId: string };
type Lot = { available: string; spent: string; expired: string };

const HOUR = 3_600_000;

async function withNodeClock<T>(skewMs: number, run: () => Promise<T>): Promise<T> {
  const now = Date.now;
  const clock = spyOn(Date, "now").mockImplementation(() => now.call(Date) + skewMs);
  try {
    return await run();
  } finally {
    clock.mockRestore();
  }
}

function holdInput(
  f: Fixture,
  account: Account,
  hold: Hold,
  customerAtoms: string,
): AcquireHoldInput {
  return {
    request_id: hold.requestId,
    attempt_id: hold.attemptId,
    billing_account_id: account.id,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "lot-clock",
    customer_atoms: customerAtoms,
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: "100",
    expires_at: new Date(Date.now() + 2 * HOUR).toISOString(),
  };
}

async function reserve(f: Fixture, ledger: Ledger, account: Account, atoms: string): Promise<Hold> {
  const hold = { requestId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
  expect(await ledger.acquireHold(holdInput(f, account, hold, atoms))).toMatchObject({
    ok: true,
    held_atoms: atoms,
  });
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

async function settle(f: Fixture, ledger: Ledger, hold: Hold, inputTokens: string) {
  expect(await ledger.commitTerminal(settlement(f, hold, inputTokens))).toMatchObject({
    ok: true,
    customer_atoms: inputTokens,
  });
}

type Scenario = {
  name: string;
  lotKind?: "CASH" | "GRANT";
  valid: Lot;
  expired: Lot;
  prepare?: (f: Fixture, ledger: Ledger, account: Account) => Promise<Hold>;
  act: (f: Fixture, ledger: Ledger, account: Account, hold: Hold | undefined) => Promise<unknown>;
};

const debtCollection: Pick<Scenario, "prepare" | "act"> = {
  prepare: async (f, ledger, account) => {
    const charged = await reserve(f, ledger, account, "40");
    const released = await reserve(f, ledger, account, "60");
    await settle(f, ledger, charged, "70");
    expect(await ledger.releaseHold(released.requestId)).toBe(true);
    return charged;
  },
  act: (_f, ledger) => ledger.collectAllDebts(),
};

const scenarios: Scenario[] = [
  {
    name: "admission",
    valid: { available: "60", spent: "0", expired: "0" },
    expired: { available: "0", spent: "0", expired: "100" },
    act: (f, ledger, account) =>
      ledger.acquireHold(
        holdInput(
          f,
          account,
          { requestId: crypto.randomUUID(), attemptId: crypto.randomUUID() },
          "40",
        ),
      ),
  },
  {
    name: "release",
    valid: { available: "100", spent: "0", expired: "0" },
    expired: { available: "60", spent: "0", expired: "40" },
    prepare: (f, ledger, account) => reserve(f, ledger, account, "40"),
    act: (_f, ledger, _account, hold) => ledger.releaseHold(hold!.requestId),
  },
  {
    name: "settlement",
    valid: { available: "70", spent: "30", expired: "0" },
    expired: { available: "60", spent: "30", expired: "10" },
    prepare: (f, ledger, account) => reserve(f, ledger, account, "40"),
    act: (f, ledger, _account, hold) => settle(f, ledger, hold!, "30"),
  },
  {
    name: "settlement above the hold",
    valid: { available: "30", spent: "70", expired: "0" },
    expired: { available: "0", spent: "40", expired: "60" },
    prepare: (f, ledger, account) => reserve(f, ledger, account, "40"),
    act: (f, ledger, _account, hold) => settle(f, ledger, hold!, "70"),
  },
  {
    name: "supplier switch",
    valid: { available: "30", spent: "0", expired: "0" },
    expired: { available: "60", spent: "0", expired: "0" },
    prepare: (f, ledger, account) => reserve(f, ledger, account, "40"),
    act: (f, ledger, _account, hold) =>
      ledger.switchSupplierAttempt({
        request_id: hold!.requestId,
        failed_attempt_id: hold!.attemptId,
        failed_outcome: "FAILED",
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "100",
        required_customer_atoms: "70",
      }),
  },
  {
    name: "cash debt collection",
    lotKind: "CASH",
    valid: { available: "30", spent: "70", expired: "0" },
    expired: { available: "0", spent: "40", expired: "60" },
    ...debtCollection,
  },
  {
    name: "grant expiry without debt collection",
    valid: { available: "60", spent: "40", expired: "0" },
    expired: { available: "0", spent: "40", expired: "60" },
    ...debtCollection,
  },
  {
    name: "expiry sweep",
    valid: { available: "100", spent: "0", expired: "0" },
    expired: { available: "0", spent: "0", expired: "100" },
    act: (_f, ledger) => ledger.expireAllLots(),
  },
];

async function readLot(db: SQL, ref: string): Promise<Lot> {
  const [lot] = await db<Lot[]>`
    SELECT available_atoms::text AS available, spent_atoms::text AS spent,
      expired_atoms::text AS expired
    FROM public.wallet_lots WHERE external_ref = ${ref}
  `;
  return lot!;
}

async function placeExpiry(db: SQL, ref: string, state: "valid" | "expired") {
  const offset = state === "valid" ? "30 minutes" : "-30 minutes";
  await db`
    UPDATE public.wallet_lots SET expires_at = clock_timestamp() + ${offset}::interval
    WHERE external_ref = ${ref}
  `;
}

async function seedLot(
  f: Fixture,
  ref: string,
  atoms = "100",
  kind: "CASH" | "GRANT" = "GRANT",
): Promise<Account> {
  const account = await f.catalog.upsertBillingAccount({
    name: ref,
    currency: "PTS",
    rpm: 10000,
    tpm: 10000000,
    concurrency: 1000,
  });
  await f.ledger.creditWallet({
    billing_account_id: account.id,
    currency: "PTS",
    external_ref: ref,
    amount_atoms: atoms,
    kind,
    expires_at: null,
  });
  return account;
}

test.each(scenarios)(
  "symptom: $name expires lots by a node clock that is an hour off",
  (scenario) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const actual: Record<string, Lot> = {};
      const expected: Record<string, Lot> = {};
      for (const state of ["valid", "expired"] as const) {
        for (const skewMs of [-HOUR, 0, HOUR]) {
          const ref = `${state}-${skewMs}`;
          const account = await seedLot(f, ref, "100", scenario.lotKind);
          const hold = await scenario.prepare?.(f, f.ledger, account);
          await placeExpiry(db, ref, state);
          await withNodeClock(skewMs, () => scenario.act(f, f.ledger, account, hold));
          actual[ref] = await readLot(db, ref);
          expected[ref] = scenario[state];
        }
      }
      expect(actual).toEqual(expected);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
);

test("symptom: closing a wallet lease expires unused lots by a node clock that is an hour off", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const actual: Record<string, Lot> = {};
    const expected: Record<string, Lot> = {};
    for (const state of ["valid", "expired"] as const) {
      for (const skewMs of [-HOUR, 0, HOUR]) {
        const ref = `lease-${state}-${skewMs}`;
        const account = await seedLot(f, ref, "100000000");
        const ledger = createLedgerEngine(db, { walletLeaseIdleReleaseMs: 60_000 });
        const holds = await Promise.all(
          Array.from({ length: 16 }, () => reserve(f, ledger, account, "200")),
        );
        for (const hold of holds) expect(await ledger.releaseHold(hold.requestId)).toBe(true);
        const [leased] = await db<{ atoms: string }[]>`
          SELECT l.remaining_atoms::text AS atoms
          FROM public.wallet_leases l JOIN public.wallets w ON w.id = l.wallet_id
          WHERE w.billing_account_id = ${account.id} AND l.state = 'ACTIVE'
        `;
        const reserved = BigInt(leased!.atoms);
        expect(reserved).toBeGreaterThan(0n);
        await placeExpiry(db, ref, state);
        await withNodeClock(skewMs, () => ledger.drain());
        actual[ref] = await readLot(db, ref);
        expected[ref] = {
          available: String(100_000_000n - (state === "valid" ? 0n : reserved)),
          spent: "0",
          expired: String(state === "valid" ? 0n : reserved),
        };
      }
    }
    expect(actual).toEqual(expected);
    expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
  }));

test.each([
  { name: "expires", expiry: "400 milliseconds", outcome: { ok: false } },
  { name: "stays valid", expiry: "1 hour", outcome: { ok: true, held_atoms: "150" } },
])(
  "symptom: a lot that $name while another lot's lock is awaited is judged after the wait",
  ({ expiry, outcome }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const account = await seedLot(f, "first");
      await f.ledger.creditWallet({
        billing_account_id: account.id,
        currency: "PTS",
        external_ref: "second",
        amount_atoms: "100",
        kind: "GRANT",
      });
      const [early, late] = await db<{ id: string }[]>`
        SELECT l.id FROM public.wallet_lots l JOIN public.wallets w ON w.id = l.wallet_id
        WHERE w.billing_account_id = ${account.id} ORDER BY l.id
      `;
      const locked = Promise.withResolvers<void>();
      const unlock = Promise.withResolvers<void>();
      const blocker = db.begin(async (tx) => {
        await tx`SELECT id FROM public.wallet_lots WHERE id = ${late!.id} FOR NO KEY UPDATE`;
        locked.resolve();
        await unlock.promise;
      });
      let admission: Promise<unknown> | undefined;
      try {
        await locked.promise;
        await db`
          UPDATE public.wallet_lots SET expires_at = clock_timestamp() + ${expiry}::interval
          WHERE id = ${early!.id}
        `;
        const hold = { requestId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
        admission = f.ledger.acquireHold(holdInput(f, account, hold, "150"));
        const observe = async () => {
          const [row] = await db<{ blocked: boolean; expired: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
            ) AS blocked, expires_at <= clock_timestamp() AS expired
            FROM public.wallet_lots WHERE id = ${early!.id}
          `;
          return row!;
        };
        let state = await observe();
        while (!state.blocked && !state.expired) state = await observe();
        expect(state).toEqual({ blocked: true, expired: false });
        while (!outcome.ok && !state.expired) state = await observe();
        unlock.resolve();
        await blocker;
        expect(await admission).toMatchObject(outcome);
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
      } finally {
        unlock.resolve();
        await Promise.allSettled([blocker, admission]);
      }
    }),
);

test.each([
  { stored: "today", daysAgo: 0, spent: "70", remaining: "930" },
  { stored: "yesterday", daysAgo: 1, spent: "0", remaining: "1000" },
])(
  "symptom: a Key budget read uses the node clock for a window stored $stored",
  ({ daysAgo, spent, remaining }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const key = await f.catalog.upsertApiKey({
        billing_account_id: f.billingAccount.id,
        name: "clock-key",
        verifier: "v-clock-key",
        prefix: "stg_clock",
        spend_limit_atoms: "1000",
        spend_limit_window: "DAILY",
      });
      const [today] = await db<{ start: Date }[]>`
        SELECT date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS start
      `;
      await db`
        UPDATE public.api_keys
        SET spent_atoms = 70, spend_window_start = stored.at, spend_window_changed_at = stored.at
        FROM (
          SELECT ${today!.start.toISOString()}::timestamptz - make_interval(days => ${daysAgo}) AS at
        ) AS stored
        WHERE id = ${key.id}
      `;
      for (const skewMs of [-48 * HOUR, 0, 48 * HOUR]) {
        const spend = await withNodeClock(skewMs, () => getApiKeySpend(db, key.id));
        expect(spend, `node clock skew ${skewMs} ms`).toMatchObject({
          spent_atoms: spent,
          remaining_atoms: remaining,
          spend_window_start: today!.start.toISOString(),
        });
      }
    }),
);
