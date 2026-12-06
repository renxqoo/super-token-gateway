import { expect, test } from "bun:test";
import { SQL } from "bun";
import {
  assertSchemaVersion,
  createLedgerEngine,
  migrate,
  SCHEMA_VERSION,
  type AcquireHoldInput,
} from "@gateway/ledger";
import { migrateGatewayThrough, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

function holdInput(
  fixture: Awaited<ReturnType<typeof seedFixture>>,
  currency: string,
  amount: string,
  intent: string | null,
): AcquireHoldInput {
  return {
    request_id: crypto.randomUUID(),
    attempt_id: crypto.randomUUID(),
    billing_account_id: fixture.billingAccount.id,
    currency,
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: intent,
    fingerprint: "same-business-intent",
    customer_atoms: amount,
    supplier_account_id: fixture.accountA.id,
    supplier_channel_id: fixture.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: "3",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

test.each([
  ["PTS", "USD", null],
  ["USD", "PTS", "with-intent"],
] as const)(
  "symptom: locking %s prevents a funded %s hold and its rejected peers from resolving (intent %s)",
  (lockedCurrency, targetCurrency, intent) =>
    withLedgerDb(async (db, url) => {
      const fixture = await seedFixture(db);
      const io = new SQL(url, {
        max: 8,
        connection: { statement_timeout: 300, lock_timeout: 800 },
      });
      const ledger = createLedgerEngine(io, { enableLeases: false, batchWindowMs: 15 });
      try {
        for (const currency of [lockedCurrency, targetCurrency]) {
          await fixture.ledger.creditWallet({
            billing_account_id: fixture.billingAccount.id,
            currency,
            external_ref: "funded-for-hold",
            kind: "CASH",
            amount_atoms: "25",
          });
        }
        const accepted = holdInput(fixture, targetCurrency, "11", intent);
        const rejected = holdInput(fixture, targetCurrency, "26", null);
        const missing = holdInput(fixture, "EUR", "1", null);
        await db.begin(async (tx) => {
          const rows = await tx`SELECT id FROM public.wallets
            WHERE billing_account_id = ${fixture.billingAccount.id} AND currency = ${lockedCurrency}
            FOR NO KEY UPDATE`;
          expect(rows).toHaveLength(1);
          const results = await Promise.all(
            [rejected, accepted, missing].map((input) => ledger.acquireHold(input)),
          );
          expect(results).toMatchObject([
            { ok: false, code: "insufficient_balance" },
            { ok: true, replayed: false, request_id: accepted.request_id, held_atoms: "11" },
            { ok: false, code: "wallet_not_found" },
          ]);
        });
        const persisted = await db`
          SELECT h.request_id, w.currency, h.held_atoms::text FROM public.billing_holds h
          JOIN public.wallets w ON w.id = h.wallet_id
          WHERE h.billing_account_id = ${fixture.billingAccount.id}`;
        expect([...persisted]).toEqual([
          { request_id: accepted.request_id, currency: targetCurrency, held_atoms: "11" },
        ]);
        expect(await ledger.getWallet(fixture.billingAccount.id, lockedCurrency)).toMatchObject({
          available_atoms: "25",
          reserved_atoms: "0",
        });
        expect(await ledger.getWallet(fixture.billingAccount.id, targetCurrency)).toMatchObject({
          available_atoms: "14",
          reserved_atoms: "11",
        });
        expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 1 });
      } finally {
        await ledger.drain();
        await io.close();
      }
    }),
);

test.each([2, 8, 20])(
  "property: %i independent workers across currencies reserve one account-scoped intent",
  (requests) =>
    withLedgerDb(async (db) => {
      const fixture = await seedFixture(db);
      const ledgers = Array.from({ length: requests }, () =>
        createLedgerEngine(db, { enableLeases: false, batchWindowMs: 1 }),
      );
      try {
        for (const currency of ["USD", "PTS"]) {
          await fixture.ledger.creditWallet({
            billing_account_id: fixture.billingAccount.id,
            currency,
            external_ref: "alternating-currencies",
            kind: "CASH",
            amount_atoms: "25",
          });
        }
        const inputs = ledgers.map((_, index) =>
          holdInput(fixture, index % 2 ? "USD" : "PTS", "11", "shared-intent"),
        );
        const results = await Promise.all(
          inputs.map((input, index) => ledgers[index]!.acquireHold(input)),
        );
        const canonical = results.find((result) => result.ok && !result.replayed);
        expect(canonical).toMatchObject({ ok: true, held_atoms: "11" });
        if (!canonical?.ok) throw new Error("Expected one new hold");
        expect(results.filter((result) => result.ok && !result.replayed)).toHaveLength(1);
        for (const result of results) {
          expect(result).toMatchObject({
            ok: true,
            request_id: canonical.request_id,
            wallet_id: canonical.wallet_id,
          });
        }
        const conflicting = {
          ...holdInput(fixture, "USD", "11", "shared-intent"),
          fingerprint: "different-intent",
        };
        expect(await fixture.ledger.acquireHold(conflicting)).toMatchObject({
          ok: false,
          code: "idempotency_conflict",
        });
        expect(
          await db`SELECT request_id, held_atoms::text FROM public.billing_holds
          WHERE billing_account_id = ${fixture.billingAccount.id}`,
        ).toEqual([{ request_id: canonical.request_id, held_atoms: "11" }]);
        expect(await fixture.ledger.getSupplierBalance(fixture.accountA.id, "USD")).toMatchObject({
          reserved_atoms: "3",
        });
        expect(await fixture.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 1 });
      } finally {
        await Promise.all(ledgers.map((ledger) => ledger.drain()));
      }
    }),
);

test.each([
  ["admission", 1n],
  ["sweep", 17n],
] as const)(
  "symptom: wallet expiry via %s rolls back legitimate accounting above the single-funding limit by %i atom(s)",
  (path, additional) =>
    withLedgerDb(
      async (db) => {
        const fixture = await seedFixture(db);
        const ledger = fixture.ledger;
        const account = fixture.billingAccount.id;
        const maxFunding = 10n ** 38n - 1n;
        const fundExpiredGrant = (amount: bigint, external_ref: string) =>
          ledger.creditWallet({
            billing_account_id: account,
            currency: "PTS",
            external_ref,
            kind: "GRANT",
            amount_atoms: amount.toString(),
            expires_at: "2000-01-01T00:00:00Z",
          });
        await fundExpiredGrant(maxFunding, "historical-expiry");
        expect(await ledger.expireAllLots()).toBe(1);
        const before = await ledger.getWallet(account, "PTS");
        expect(before).toMatchObject({
          expired_atoms: maxFunding.toString(),
          available_atoms: "0",
        });
        await migrate(db);
        expect(await assertSchemaVersion(db)).toBe(SCHEMA_VERSION);
        expect(await ledger.getWallet(account, "PTS")).toEqual(before);
        await fundExpiredGrant(additional, "new-expiry");
        await ledger.creditWallet({
          billing_account_id: account,
          currency: "USD",
          external_ref: "untouched-funding",
          kind: "CASH",
          amount_atoms: "19",
        });
        if (path === "sweep") expect(await ledger.expireAllLots()).toBe(1);
        const denied = holdInput(fixture, "PTS", "1", null);
        const admitted = holdInput(fixture, "USD", "9", null);
        expect(
          await Promise.all([ledger.acquireHold(denied), ledger.acquireHold(admitted)]),
        ).toMatchObject([
          { ok: false, code: "insufficient_balance" },
          { ok: true, request_id: admitted.request_id, held_atoms: "9" },
        ]);
        expect(await ledger.expireAllLots()).toBe(0);
        expect(await ledger.getWallet(account, "PTS")).toMatchObject({
          available_atoms: "0",
          expired_atoms: (maxFunding + additional).toString(),
          reserved_atoms: "0",
        });
        expect(await ledger.getWallet(account, "USD")).toMatchObject({
          available_atoms: "10",
          expired_atoms: "0",
          reserved_atoms: "9",
        });
        expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 1 });
      },
      (db) => migrateGatewayThrough(db, 2026120606),
    ),
);

test.each([1n, 11n])(
  "symptom: lifetime wallet spend rejects another funded debit of %i atom(s) after the single-funding limit",
  (additional) =>
    withLedgerDb(
      async (db) => {
        const { billingAccount, ledger } = await seedFixture(db);
        const maxFunding = 10n ** 38n - 1n;
        for (const [index, atoms] of [maxFunding, additional].entries()) {
          if (index === 1) {
            const before = await ledger.getWallet(billingAccount.id, "PTS");
            expect(before).toMatchObject({
              spent_atoms: maxFunding.toString(),
              available_atoms: "0",
            });
            await migrate(db);
            expect(await assertSchemaVersion(db)).toBe(SCHEMA_VERSION);
            expect(await ledger.getWallet(billingAccount.id, "PTS")).toEqual(before);
          }
          await ledger.creditWallet({
            billing_account_id: billingAccount.id,
            currency: "PTS",
            external_ref: `funding-${index}`,
            kind: "CASH",
            amount_atoms: atoms.toString(),
          });
          const input = {
            billing_account_id: billingAccount.id,
            currency: "PTS",
            external_ref: `debit-${index}`,
            reason: "fixture debit",
            delta_atoms: (-atoms).toString(),
          };
          expect(await ledger.adjustWallet(input)).toMatchObject({
            funded_atoms: atoms.toString(),
            available_atoms: "0",
          });
          expect(await ledger.adjustWallet(input)).toMatchObject({ replayed: true });
        }
        expect(await ledger.getWallet(billingAccount.id, "PTS")).toMatchObject({
          spent_atoms: (maxFunding + additional).toString(),
          available_atoms: "0",
          debt_atoms: "0",
        });
        expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      },
      (db) => migrateGatewayThrough(db, 2026120606),
    ),
);
