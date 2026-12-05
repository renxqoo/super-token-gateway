import { expect, test } from "bun:test";
import { canonical } from "@gateway/kernel";
import { createLedgerQueries } from "@gateway/ledger";
import { waitFor } from "./adversarial-billing-fixture.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([
  { field: "identical", change: {} },
  { field: "reason", change: { reason: "Different transfer" } },
  { field: "currency", change: { currency: "EUR" } },
  { field: "amount", change: { amount_atoms: "33" } },
])(
  "symptom: concurrent supplier recharge with $field payload loses its replay or conflict receipt",
  ({ change }) =>
    withLedgerDb(async (db) => {
      const { ledger, accountA } = await seedFixture(db);
      const queries = createLedgerQueries(db);
      const original = {
        account_id: accountA.id,
        external_ref: "bank-wire",
        amount_atoms: "31",
        currency: "USD",
        reason: "Bank transfer",
      };
      const inputs = [original, { ...original, ...change }];
      const balances = new Map<string, bigint>();
      for (const { currency } of inputs) {
        balances.set(
          currency,
          BigInt((await ledger.getSupplierBalance(accountA.id, currency)).balance_atoms),
        );
      }
      const { pending } = await db.begin(async (tx) => {
        await tx`LOCK TABLE public.supplier_root_balances IN SHARE MODE`;
        const pending = Promise.allSettled(inputs.map((input) => ledger.rechargeSupplier(input)));
        await waitFor(async () => {
          const [row] = await db`SELECT count(*)::int AS blocked FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid)) > 0`;
          return row?.blocked === 2;
        });
        return { pending };
      });
      const calls = await pending;
      const winnerIndex = calls.findIndex((x) => x.status === "fulfilled" && !x.value.replayed);
      expect(winnerIndex).toBeGreaterThanOrEqual(0);
      const winner = calls[winnerIndex]!;
      if (winner.status !== "fulfilled") throw new Error("Expected an applied recharge");
      const applied = inputs[winnerIndex]!;
      const other = calls[1 - winnerIndex];
      if (Object.keys(change).length === 0) {
        expect(other).toMatchObject({
          status: "fulfilled",
          value: { ...winner.value, replayed: true },
        });
      } else {
        expect(other).toMatchObject({
          status: "rejected",
          reason: { code: "adjustment_conflict" },
        });
      }
      expect(await ledger.rechargeSupplier(applied)).toEqual({ ...winner.value, replayed: true });
      for (const [currency, before] of balances) {
        expect(await ledger.getSupplierBalance(accountA.id, currency)).toMatchObject({
          balance_atoms: String(
            before + (currency === applied.currency ? BigInt(applied.amount_atoms) : 0n),
          ),
        });
      }
      const ops = await queries.listFundingOperations({
        account_id: accountA.id,
        kind: "SUPPLIER_RECHARGE",
      });
      expect(ops.items.filter((op) => op.external_ref === original.external_ref)).toMatchObject([
        {
          id: winner.value.operation_id,
          currency: applied.currency,
          amount_atoms: applied.amount_atoms,
        },
      ]);
      expect((await ledger.auditConservation()).ok).toBe(true);
    }),
);

test.each(["recharge", "adjustment"] as const)(
  "symptom: partial %s funding permits a debit against a net supplier deficit",
  (fund) =>
    withLedgerDb(async (db) => {
      const { ledger, accountA, accountB } = await seedFixture(db);
      const scope = { account_id: accountA.id, currency: "USD" };
      const adjust = (delta_atoms: string, external_ref: string, allow_negative = false) =>
        ledger.adjustSupplierBalance({
          ...scope,
          delta_atoms,
          external_ref,
          allow_negative,
          reason: "Balance correction",
        });
      await adjust("-1000010", "force", true);
      const add = (amount_atoms: string, external_ref: string) =>
        fund === "recharge"
          ? ledger.rechargeSupplier({ ...scope, amount_atoms, external_ref })
          : adjust(amount_atoms, external_ref);
      await ledger.rechargeSupplier({
        account_id: accountA.id,
        currency: "EUR",
        external_ref: "unrelated-currency",
        amount_atoms: "9007199254740993",
      });
      const balances = async () =>
        new Map(
          (await ledger.listSupplierBalances([accountA.id, accountB.id])).map((item) => [
            item.account_id,
            item,
          ]),
        );
      await add("5", "partial");
      expect(await ledger.getSupplierBalance(accountA.id, "USD")).toMatchObject({
        balance_atoms: "-5",
        reserved_atoms: "0",
      });
      await expect(adjust("-1", "debit")).rejects.toMatchObject({
        code: "supplier_insufficient_balance",
      });
      const afterRejection = await balances();
      expect(afterRejection.get(accountA.id)).toMatchObject({
        state: "RECONCILE_REQUIRED",
        balances: [
          {
            currency: "EUR",
            balance_atoms: "9007199254740993",
            reserved_atoms: "0",
            spent_atoms: "0",
          },
          { currency: "USD", balance_atoms: "-5", reserved_atoms: "0", spent_atoms: "0" },
        ],
      });
      expect(afterRejection.get(accountB.id)).toMatchObject({
        state: "ACTIVE",
        balances: [
          { currency: "USD", balance_atoms: "1000000", reserved_atoms: "0", spent_atoms: "0" },
        ],
      });
      await add("6", "cover");
      expect(await adjust("-1", "debit")).toMatchObject({
        replayed: false,
        total_balance_atoms: "0",
      });
      const recovered = await balances();
      expect(recovered.get(accountA.id)?.balances).toEqual([
        {
          currency: "EUR",
          balance_atoms: "9007199254740993",
          reserved_atoms: "0",
          spent_atoms: "0",
        },
        { currency: "USD", balance_atoms: "0", reserved_atoms: "0", spent_atoms: "0" },
      ]);
      expect(recovered.get(accountB.id)).toEqual(afterRejection.get(accountB.id));
      expect((await ledger.auditConservation()).ok).toBe(true);
    }),
);

test.each(["recharge", "adjustment"] as const)(
  "symptom: %s rejects a receipt replay using another spelling of the same UUID",
  (kind) =>
    withLedgerDb(async (db) => {
      const { ledger, accountA } = await seedFixture(db);
      const op = (account_id: string, reason = "Mixed case transfer") => {
        const input = { account_id, currency: "USD", external_ref: "uuid-case", reason };
        return kind === "recharge"
          ? ledger.rechargeSupplier({ ...input, amount_atoms: "19" })
          : ledger.adjustSupplierBalance({ ...input, delta_atoms: "19" });
      };
      const account_id = accountA.id.toUpperCase();
      const original = await op(account_id);
      expect(await op(accountA.id)).toEqual({ ...original, replayed: true });
      const historicalInput = {
        account_id,
        currency: "USD",
        reason: "Mixed case transfer",
        ...(kind === "recharge"
          ? { amount_atoms: "19" }
          : { delta_atoms: "19", allow_negative: false }),
      };
      const historicalDigest = new Bun.CryptoHasher("sha256")
        .update(canonical(historicalInput))
        .digest("hex");
      await db`UPDATE public.funding_operations SET fingerprint=${historicalDigest} WHERE id=${original.operation_id}::uuid`;
      expect(await op(accountA.id)).toEqual({ ...original, replayed: true });
      if (kind === "adjustment") {
        await expect(
          ledger.adjustSupplierBalance({
            account_id,
            currency: "USD",
            external_ref: "uuid-case",
            delta_atoms: "19",
            allow_negative: true,
            reason: "Mixed case transfer",
          }),
        ).rejects.toMatchObject({ code: "adjustment_conflict" });
      }
      await expect(op(accountA.id, "Another transfer")).rejects.toMatchObject({
        code: "adjustment_conflict",
      });
      expect(await ledger.getSupplierBalance(accountA.id, "USD")).toMatchObject({
        balance_atoms: "1000019",
      });
    }),
);

test("a recharge for a missing account returns the account lookup error", () =>
  withLedgerDb(async (db) => {
    const { ledger } = await seedFixture(db);
    await expect(
      ledger.rechargeSupplier({
        account_id: crypto.randomUUID(),
        currency: "USD",
        amount_atoms: "1",
        external_ref: "missing",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  }));
