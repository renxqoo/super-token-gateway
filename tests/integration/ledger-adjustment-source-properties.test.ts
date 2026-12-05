import { expect, test } from "bun:test";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([
  { policy: "GIFT_FIRST", kind: "CASH", amount: "6" },
  { policy: "CASH_FIRST", kind: "GRANT", amount: "11" },
] as const)(
  "symptom: $kind debit follows $policy and spends the wrong lot",
  ({ policy, kind, amount }) =>
    withLedgerDb(async (db) => {
      const { ledger, billingAccount } = await seedFixture(db);
      const wallet = { billing_account_id: billingAccount.id, currency: "PTS" };
      for (const source of ["CASH", "GRANT"] as const) {
        await ledger.creditWallet({
          ...wallet,
          kind: source,
          external_ref: source,
          amount_atoms: "100",
        });
      }
      await ledger.configureWalletCredit({
        ...wallet,
        credit_limit_atoms: "0",
        expected_version: "0",
        policy,
      });
      const input = {
        ...wallet,
        lot_kind: kind,
        external_ref: "typed-debit",
        delta_atoms: "-" + amount,
        reason: "Reversal",
      };
      const changed = await ledger.adjustWallet(input);
      expect(changed).toMatchObject({ funded_atoms: amount, debt_delta_atoms: "0" });
      const lots =
        await db`SELECT kind, available_atoms::text AS available FROM public.wallet_lots ORDER BY kind`;
      const left = String(100n - BigInt(amount));
      expect(lots).toEqual([
        { kind: "CASH", available: kind === "CASH" ? left : "100" },
        { kind: "GRANT", available: kind === "GRANT" ? left : "100" },
      ]);
      expect(await ledger.adjustWallet(input)).toMatchObject({
        operation_id: changed.operation_id,
        replayed: true,
      });
      await expect(
        ledger.adjustWallet({ ...input, lot_kind: kind === "CASH" ? "GRANT" : "CASH" }),
      ).rejects.toMatchObject({ code: "adjustment_conflict" });
      expect((await ledger.auditConservation()).ok).toBe(true);
    }),
);

test.each([
  ["2", "1"],
  ["3", "5"],
])(
  "symptom: manual settlement replaces the authorized flat rate %s with %s",
  (authorizedRate, substitutedRate) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const makePrice = (numerator: string) =>
        f.catalog.createPriceVersion({
          side: "CUSTOMER",
          currency: "PTS",
          basis: "PROVIDER_USAGE",
          rates: { input_tokens: { numerator, denominator: "1" } },
        });
      const authorized = await makePrice(authorizedRate);
      const substituted = await makePrice(substitutedRate);
      const requestId = crypto.randomUUID();
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        amount_atoms: "100",
        external_ref: "cash",
      });
      expect(
        await f.ledger.acquireHold({
          request_id: requestId,
          attempt_id: crypto.randomUUID(),
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          model: "gpt-4o",
          operation: "chat",
          idempotency_key: null,
          fingerprint: requestId,
          customer_atoms: "30",
          customer_price_version_id: authorized.id,
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_cost_version_id: f.costPrice.id,
          supplier_currency: "USD",
          supplier_atoms: "10",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ ok: true });
      expect(await f.ledger.markUnknown(requestId)).toBe(true);
      const input = {
        request_id: requestId,
        action: "SETTLE" as const,
        reason: "Validated supplier usage",
        actor: "finance",
        usage: { input_tokens: "7" },
        supplier_cost_atoms: "3",
      };
      await expect(
        f.ledger.resolveRequest({ ...input, billing_price_id: substituted.id }),
      ).rejects.toMatchObject({
        code: "reconcile_required_conflict",
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        reserved_atoms: "30",
        spent_atoms: "0",
      });
      const applied = await f.ledger.resolveRequest({ ...input, billing_price_id: authorized.id });
      expect(applied).toMatchObject({ replayed: false, state: "UNKNOWN_RESOLVED" });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        reserved_atoms: "0",
        spent_atoms: String(7n * BigInt(authorizedRate)),
      });
    }),
);
