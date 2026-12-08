import { expect, test } from "bun:test";
import { canonical } from "@gateway/kernel";
import {
  createCatalogRepository,
  createChannelRuntimeOverrideRepository,
  createLedgerEngine,
  migrate,
} from "@gateway/ledger";
import { migrateGatewayThrough, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test("the points migrations upgrade the published routing database without losing routing state or existing funds", () =>
  withLedgerDb(
    async (db) => {
      const f = await seedFixture(db);
      const routing = createChannelRuntimeOverrideRepository(db);
      await routing.upsert({ channel_id: f.channelA.id, mode: "DEWEIGHTED", weight_factor: 0.25 });
      const wallet = { billing_account_id: f.billingAccount.id, currency: "PTS" };
      await f.ledger.creditWallet({
        ...wallet,
        external_ref: "before-points",
        amount_atoms: "375",
        kind: "CASH",
      });
      const legacyMigrations =
        await db`SELECT version, checksum FROM public.schema_migrations ORDER BY version`;
      expect(legacyMigrations.at(-1)?.version).toBe(2026120803);

      await migrate(db);
      const upgradedMigrations =
        await db`SELECT version, checksum FROM public.schema_migrations ORDER BY version`;
      expect(upgradedMigrations.slice(0, legacyMigrations.length)).toEqual(legacyMigrations);
      expect(await routing.list()).toMatchObject([
        { channel_id: f.channelA.id, mode: "DEWEIGHTED", weight_factor: 0.25 },
      ]);
      expect(await f.ledger.getWallet(wallet.billing_account_id, wallet.currency)).toMatchObject({
        available_atoms: "375",
        reserved_atoms: "0",
        spent_atoms: "0",
      });

      const pointsAccount = await f.catalog.upsertBillingAccount({
        name: "Points after routing upgrade",
        currency: "POINTS",
        rpm: 100,
        tpm: 1000,
        concurrency: 5,
      });
      await f.ledger.creditWallet({
        billing_account_id: pointsAccount.id,
        currency: "POINTS",
        external_ref: `points-order:${crypto.randomUUID()}`,
        amount_atoms: "11",
        kind: "CASH",
      });
      expect(await f.ledger.getWallet(pointsAccount.id, "POINTS")).toMatchObject({
        available_atoms: "11",
        reserved_atoms: "0",
        spent_atoms: "0",
      });
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    },
    (db) => migrateGatewayThrough(db, 2026120803),
  ));

test.each([
  [80, "20", "80"],
  [1000, "0", "100"],
])(
  "a new points request consumes a gift of %i atoms credited through another instance first",
  (giftAtoms, cashSpent, giftSpent) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const inference = createLedgerEngine(db, {
        batchWindowMs: 4,
        leaseIdleReleaseMs: 60_000,
        leaseTtlMs: 60_000,
      });
      try {
        const customer = await f.catalog.upsertBillingAccount({
          name: "Points funding priority",
          currency: "POINTS",
          rpm: 10000,
          tpm: 10000000,
          concurrency: 1000,
        });
        const price = await f.catalog.createPriceVersion({
          side: "CUSTOMER",
          currency: "POINTS",
          basis: "PROVIDER_USAGE",
          rates: f.flatBillingPrice.rates,
        });
        const wallet = { billing_account_id: customer.id, currency: "POINTS" };
        const cash = await f.ledger.creditWallet({
          ...wallet,
          external_ref: `points-order:${crypto.randomUUID()}`,
          amount_atoms: "100000000",
          kind: "CASH",
        });
        await f.ledger.rechargeSupplier({
          account_id: f.accountA.id,
          currency: "USD",
          external_ref: "points-funding-priority",
          amount_atoms: "100000000",
        });
        const makeInput = () => ({
          ...wallet,
          request_id: crypto.randomUUID(),
          attempt_id: crypto.randomUUID(),
          operation: "chat" as const,
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "points-funding-priority",
          customer_atoms: "200",
          customer_price_version_id: price.id,
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_cost_version_id: f.costPrice.id,
          supplier_atoms: "100",
          expires_at: new Date(Date.now() + 30_000).toISOString(),
        });
        const settle = (input: ReturnType<typeof makeInput>) =>
          inference.commitTerminal({
            request_id: input.request_id,
            selected_attempt_id: input.attempt_id,
            channel_id: f.channelA.id,
            billing_price_id: price.id,
            cost_version_id: f.costPrice.id,
            usage: { input_tokens: "100", output_tokens: "0" },
            billing_pricing: { currency: "POINTS", rates: price.rates },
            billing_basis: "PROVIDER_USAGE",
            supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
            supplier_currency: "USD",
          });
        const warmup = Array.from({ length: 16 }, makeInput);
        const admitted = await Promise.all(warmup.map((input) => inference.acquireHold(input)));
        expect(admitted.map((result) => result.ok)).toEqual(Array(16).fill(true));
        for (const input of warmup) expect(await settle(input)).toMatchObject({ ok: true });

        const gift = await f.ledger.creditWallet({
          ...wallet,
          external_ref: `points-bonus:${crypto.randomUUID()}`,
          amount_atoms: String(giftAtoms),
          kind: "GRANT",
        });
        const input = makeInput();
        expect(await inference.acquireHold(input)).toMatchObject({ ok: true, held_atoms: "200" });
        expect(await settle(input)).toMatchObject({
          ok: true,
          customer_atoms: "100",
          supplier_cost_atoms: "50",
        });
        const lots = await f.ledger.getLots([cash.lot_id, gift.lot_id]);
        expect(lots.find((lot) => lot.id === cash.lot_id)?.spent_atoms).toBe(
          String(1600n + BigInt(cashSpent)),
        );
        expect(lots.find((lot) => lot.id === gift.lot_id)?.spent_atoms).toBe(giftSpent);
        expect((await f.ledger.auditConservation()).ok).toBe(true);
      } finally {
        await inference.drain();
      }
    }),
);

test.each(["lowercase", "uppercase", "legacy uppercase"])(
  "gift clawback, replay, and cancellation use the original lot identity (%s)",
  (spelling) =>
    withLedgerDb(async (db) => {
      const { catalog, ledger } = await seedFixture(db);
      const customer = await catalog.upsertBillingAccount({
        name: "Gift refund identity",
        currency: "POINTS",
        rpm: 100,
        tpm: 1000,
        concurrency: 2,
      });
      const wallet = { billing_account_id: customer.id, currency: "POINTS" };
      const lot = await ledger.creditWallet({
        ...wallet,
        external_ref: `points-bonus:${crypto.randomUUID()}`,
        amount_atoms: "30",
        kind: "GRANT",
      });
      const externalRef = `points-refund-bonus:${crypto.randomUUID()}`;
      const reason = "Points purchase refund";
      const adjust = (target_lot_id: string) =>
        ledger.adjustWallet({
          ...wallet,
          target_lot_id,
          external_ref: externalRef,
          delta_atoms: "-11",
          lot_kind: "GRANT",
          point_refund_debit: true,
          reason,
        });
      const lower = lot.lot_id;
      const upper = lower.toUpperCase();
      const debit = await adjust(spelling === "lowercase" ? lower : upper);
      expect(debit).toMatchObject({ replayed: false, delta_atoms: "-11" });
      if (spelling === "legacy uppercase") {
        const fingerprint = new Bun.CryptoHasher("sha256")
          .update(
            canonical({
              ...wallet,
              target_lot_id: upper,
              delta_atoms: "-11",
              lot_kind: "GRANT",
              force_debt: false,
              point_refund_debit: true,
              reason,
            }),
          )
          .digest("hex");
        await db`
          UPDATE public.funding_operations
          SET fingerprint = ${fingerprint}, payload = payload || jsonb_build_object('target_lot_id', ${upper}::text)
          WHERE id = ${debit.operation_id}::uuid
        `;
      }
      const lots = await ledger.getLots([lower]);
      expect(lots).toHaveLength(1);
      expect(lots[0]).toMatchObject({
        available_atoms: "19",
        adjusted_atoms: "11",
        refund_adjusted_atoms: "11",
      });
      expect(await adjust(spelling === "lowercase" ? upper : lower)).toMatchObject({
        replayed: true,
        operation_id: debit.operation_id,
        delta_atoms: "-11",
      });
      expect(
        await ledger.adjustWallet({
          ...wallet,
          target_lot_id: lower,
          external_ref: `restore:${externalRef}`,
          reverse_adjustment_ref: externalRef,
          delta_atoms: "11",
          lot_kind: "GRANT",
          reason: "Restore points from canceled purchase refund",
        }),
      ).toMatchObject({ replayed: false, available_atoms: "30" });
      expect((await ledger.getLots([lower]))[0]).toMatchObject({
        available_atoms: "30",
        adjusted_atoms: "0",
        refund_adjusted_atoms: "0",
      });
    }),
);

test.each([
  { mode: "live", held: 10, actual: 8, available: 10, charged: 8, supplier: 4 },
  { mode: "live", held: 10, actual: 10, available: 10, charged: 10, supplier: 5 },
  { mode: "live", held: 10, actual: 12, available: 10, charged: 10, supplier: 6 },
  { mode: "live", held: 10, actual: 26, available: 50, charged: 10, supplier: 13 },
  { mode: "receipt", held: 10, actual: 8, available: 10, charged: 8, supplier: 4 },
  { mode: "receipt", held: 10, actual: 26, available: 50, charged: 10, supplier: 13 },
])(
  "prepaid $mode settlement charges at most $held even if usage is $actual and the wallet has $available",
  (scenario) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { catalog, ledger } = f;
      const customer = await catalog.upsertBillingAccount({
        name: "Prepaid points",
        currency: "POINTS",
        rpm: 60,
        tpm: 600,
        concurrency: 2,
      });
      const price = await catalog.createPriceVersion({
        side: "CUSTOMER",
        currency: "POINTS",
        basis: "PROVIDER_USAGE",
        rates: f.flatBillingPrice.rates,
      });
      const credit = (amount: number) =>
        ledger.creditWallet({
          billing_account_id: customer.id,
          currency: "POINTS",
          kind: "CASH",
          amount_atoms: String(amount),
          external_ref: `points-order:${crypto.randomUUID()}`,
        });
      await credit(scenario.available);
      const request_id = crypto.randomUUID();
      const attempt_id = crypto.randomUUID();
      expect(
        await ledger.acquireHold({
          request_id,
          attempt_id,
          billing_account_id: customer.id,
          currency: "POINTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "prepaid-overrun",
          customer_atoms: String(scenario.held),
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: String(scenario.supplier),
          customer_price_version_id: price.id,
          supplier_cost_version_id: f.costPrice.id,
          expires_at: new Date(Date.now() + 30_000).toISOString(),
        }),
      ).toMatchObject({ ok: true, held_atoms: String(scenario.held) });
      const settle = () =>
        ledger.commitTerminal({
          request_id,
          selected_attempt_id: attempt_id,
          channel_id: f.channelA.id,
          billing_price_id: price.id,
          cost_version_id: f.costPrice.id,
          usage: { input_tokens: String(scenario.actual), output_tokens: "0" },
          billing_pricing: { currency: "POINTS", rates: price.rates },
          billing_basis: "PROVIDER_USAGE",
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
        });
      const usage = { input_tokens: String(scenario.actual), output_tokens: "0" };
      if (scenario.mode === "receipt") {
        const receiptId = crypto.randomUUID();
        expect(await ledger.markUnknown(request_id, new Map([[attempt_id, receiptId]]))).toBe(true);
        expect(
          await ledger.submitReconciliationReceipt({
            request_id,
            attempt_id,
            account_id: f.accountA.id,
            channel_id: f.channelA.id,
            currency: "USD",
            provider_request_id: receiptId,
            evidence_ref: `confirmed:${receiptId}`,
            actor: "fixture",
            verdict: "FINAL",
            supplier_cost_atoms: String(scenario.supplier),
            customer_usage: usage,
          }),
        ).toEqual({ status: "accepted" });
        expect(await ledger.processReconciliation(10)).toMatchObject({ receipts: 1 });
      }
      for (const replayed of scenario.mode === "receipt" ? [true] : [false, true]) {
        expect(await settle()).toMatchObject({
          ok: true,
          replayed,
          customer_atoms: String(scenario.charged),
          funded_atoms: String(scenario.charged),
          debt_atoms: "0",
          supplier_cost_atoms: String(scenario.supplier),
        });
      }
      const events =
        await db`SELECT payload FROM public.outbox_events WHERE request_id = ${request_id} AND kind = 'billing.settled'`;
      expect(events).toHaveLength(1);
      if (scenario.actual > scenario.held) {
        expect(events[0]!.payload).toMatchObject({
          points_overrun_atoms: String(scenario.actual - scenario.held),
          quoted_customer_atoms: String(scenario.held),
          computed_customer_atoms: String(scenario.actual),
        });
      } else {
        expect(events[0]!.payload).not.toHaveProperty("points_overrun_atoms");
      }
      await credit(3);
      expect(await ledger.getWallet(customer.id, "POINTS")).toMatchObject({
        available_atoms: String(scenario.available - scenario.charged + 3),
        spent_atoms: String(scenario.charged),
        debt_atoms: "0",
      });
      expect((await ledger.auditConservation()).ok).toBe(true);
    }),
);

test("0046 separates historical adjustments from usage and preserves a pending refund cancellation", async () => {
  await withLedgerDb(
    async (db) => {
      const catalog = createCatalogRepository(db);
      const account = await catalog.upsertBillingAccount({
        name: "Pre-0046 Points",
        currency: "POINTS",
        rpm: 1000,
        tpm: 1000000,
        concurrency: 100,
      });
      const lotId = crypto.randomUUID();
      const orderRef = `points-order:${crypto.randomUUID()}`;
      const pendingRef = `points-refund:${crypto.randomUUID()}`;
      const canceledRef = `points-refund:${crypto.randomUUID()}`;
      const [wallet] = await db<{ id: string }[]>`
        UPDATE public.wallets SET available_atoms = 870, spent_atoms = 130
        WHERE billing_account_id = ${account.id} AND currency = 'POINTS'
        RETURNING id
      `;
      const walletId = wallet!.id;
      await db`
        INSERT INTO public.wallet_lots (id, wallet_id, external_ref, kind, issued_atoms, available_atoms, spent_atoms)
        VALUES (${lotId}, ${walletId}, ${orderRef}, 'CASH', 1000, 870, 130)
      `;
      const credit = crypto.randomUUID();
      const settlement = crypto.randomUUID();
      await db`
        INSERT INTO public.ledger_entries
          (journal_id, ordinal, side, entity_id, reference, kind, currency, account, atoms)
        VALUES
          (${credit}, 0, 'CUSTOMER', ${walletId}, ${orderRef}, 'CREDIT', 'POINTS', ${`lot:${lotId}:available`}, 1000),
          (${credit}, 1, 'CUSTOMER', ${walletId}, ${orderRef}, 'CREDIT', 'POINTS', 'system:funding', -1000),
          (${settlement}, 0, 'CUSTOMER', ${walletId}, 'settled-request', 'SETTLE', 'POINTS', ${`lot:${lotId}:available`}, -70),
          (${settlement}, 1, 'CUSTOMER', ${walletId}, 'settled-request', 'SETTLE', 'POINTS', 'system:revenue', 70)
      `;
      for (const [ref, delta, reverseRef] of [
        [pendingRef, -60, null],
        [canceledRef, -30, null],
        [`restore:${canceledRef}`, 30, canceledRef],
      ] as const) {
        const op = crypto.randomUUID();
        const payload = {
          target_lot_id: lotId,
          ...(reverseRef ? { reverse_adjustment_ref: reverseRef } : {}),
        };
        await db`
          INSERT INTO public.funding_operations
            (id, side, entity_id, kind, external_ref, fingerprint, amount_atoms, currency, payload)
          VALUES (${op}, 'CUSTOMER', ${walletId}, 'ADJUST', ${ref}, ${"a".repeat(64)}, ${delta}, 'POINTS', ${payload}::jsonb)
        `;
        await db`
          INSERT INTO public.ledger_entries
            (journal_id, ordinal, side, entity_id, reference, kind, currency, account, atoms)
          VALUES
            (${op}, 0, 'CUSTOMER', ${walletId}, ${`wallet_adjust:${ref}`}, 'ADJUST', 'POINTS', ${`lot:${lotId}:available`}, ${delta}),
            (${op}, 1, 'CUSTOMER', ${walletId}, ${`wallet_adjust:${ref}`}, 'ADJUST', 'POINTS', 'system:adjustment', ${-delta})
        `;
      }
      await migrate(db);

      const ledger = createLedgerEngine(db);
      try {
        expect(await ledger.getWalletWithLots(account.id, "POINTS")).toMatchObject({
          available_atoms: "870",
          spent_atoms: "70",
          lots: [{ id: lotId, available_atoms: "870", spent_atoms: "70" }],
        });
        expect((await ledger.auditConservation()).ok).toBe(true);
        for (const replayed of [false, true]) {
          expect(
            await ledger.adjustWallet({
              billing_account_id: account.id,
              currency: "POINTS",
              external_ref: `restore:${pendingRef}`,
              delta_atoms: "60",
              lot_kind: "CASH",
              target_lot_id: lotId,
              reverse_adjustment_ref: pendingRef,
              reason: "Restore points from canceled purchase refund",
            }),
          ).toMatchObject({ replayed, available_atoms: "930" });
        }
        expect(await ledger.getWalletWithLots(account.id, "POINTS")).toMatchObject({
          available_atoms: "930",
          spent_atoms: "70",
          lots: [{ id: lotId, available_atoms: "930", spent_atoms: "70" }],
        });
        expect((await ledger.auditConservation()).ok).toBe(true);
      } finally {
        await ledger.drain();
      }
    },
    (db) => migrateGatewayThrough(db, 2026120804),
  );
});

test.each([0, 19, 30])(
  "the points upgrade treats %d collected account debt atoms as adjustments",
  (collected) =>
    withLedgerDb(
      async (db) => {
        const catalog = createCatalogRepository(db);
        const account = await catalog.upsertBillingAccount({
          name: "Legacy account debt",
          currency: "POINTS",
          rpm: 60,
          tpm: 600,
          concurrency: 2,
        });
        const [wallet] = await db<{ id: string }[]>`
      UPDATE public.wallets SET available_atoms = ${100 - collected}, spent_atoms = ${collected}, debt_atoms = ${30 - collected}
      WHERE billing_account_id = ${account.id} RETURNING id
    `;
        const lot = crypto.randomUUID();
        const ref = `points-order:${crypto.randomUUID()}`;
        await db`
      INSERT INTO public.wallet_lots (id, wallet_id, external_ref, kind, issued_atoms, available_atoms, spent_atoms)
      VALUES (${lot}, ${wallet!.id}, ${ref}, 'CASH', 100, ${100 - collected}, ${collected})
    `;
        const lotAccount = `lot:${lot}:available`;
        for (const [kind, creditAccount, debitAccount, amount] of [
          ["CREDIT", lotAccount, "system:funding", 100],
          ["ADJUST", "system:adjustment", "system:receivable", 30],
          ["DEBT_COLLECT", "system:receivable", lotAccount, collected],
        ] as const) {
          if (amount === 0) continue;
          const journal = crypto.randomUUID();
          await db`
        INSERT INTO public.ledger_entries (journal_id, ordinal, side, entity_id, reference, kind, currency, account, atoms)
        VALUES (${journal}, 0, 'CUSTOMER', ${wallet!.id}, ${ref}, ${kind}, 'POINTS', ${creditAccount}, ${amount}),
          (${journal}, 1, 'CUSTOMER', ${wallet!.id}, ${ref}, ${kind}, 'POINTS', ${debitAccount}, ${-amount})
      `;
        }
        await migrate(db);
        const ledger = createLedgerEngine(db);
        try {
          expect(await ledger.getWalletWithLots(account.id, "POINTS")).toMatchObject({
            spent_atoms: "0",
            debt_atoms: String(30 - collected),
            lots: [{ id: lot, adjusted_atoms: String(collected) }],
          });
          await ledger.collectAllDebts();
          expect(await ledger.getWalletWithLots(account.id, "POINTS")).toMatchObject({
            available_atoms: "70",
            spent_atoms: "0",
            debt_atoms: "0",
            lots: [{ id: lot, adjusted_atoms: "30", spent_atoms: "0" }],
          });
          expect((await ledger.auditConservation()).ok).toBe(true);
        } finally {
          await ledger.drain();
        }
      },
      (db) => migrateGatewayThrough(db, 2026120807),
    ),
);
