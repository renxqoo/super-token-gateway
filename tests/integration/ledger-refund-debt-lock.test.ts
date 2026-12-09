import { expect, test } from "bun:test";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([1, 50, 80, 110])(
  "G1.2 refund of %i atoms shares wallet-first lock order and preserves exact balances",
  (amount) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.configureWalletCredit({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        expected_version: "0",
        credit_limit_atoms: "1000",
      });
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "cash-1",
        amount_atoms: "9007199254740993",
        kind: "CASH",
      });
      const wBig = await f.ledger.getWallet(f.billingAccount.id, "PTS");
      expect(wBig?.available_atoms).toBe("9007199254740993");

      const proj2 = await f.catalog.upsertBillingAccount({
        name: "debt-billingAccount",
        currency: "PTS",
        rpm: 1000,
        tpm: 1000000,
        concurrency: 100,
      });
      await f.ledger.configureWalletCredit({
        billing_account_id: proj2.id,
        currency: "PTS",
        expected_version: "0",
        credit_limit_atoms: "50",
      });
      await f.ledger.creditWallet({
        billing_account_id: proj2.id,
        currency: "PTS",
        external_ref: "small-cash",
        amount_atoms: "100",
        kind: "CASH",
      });

      const reqId = crypto.randomUUID();
      const attId = crypto.randomUUID();
      const hold = await f.ledger.acquireHold({
        request_id: reqId,
        attempt_id: attId,
        billing_account_id: proj2.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "fp-debt",
        customer_atoms: "120",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "50",
        expires_at: new Date(Date.now() + 30000).toISOString(),
      });
      expect(hold).toMatchObject({ ok: true, held_atoms: "120", credit_atoms: "20" });

      const settled = await f.ledger.commitTerminal({
        request_id: reqId,
        selected_attempt_id: attId,
        channel_id: f.channelA.id,
        billing_price_id: f.flatBillingPrice.id,
        cost_version_id: f.costPrice.id,
        usage: { input_tokens: "100", output_tokens: "80" },
        billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
        billing_basis: "PROVIDER_USAGE",
        supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
        supplier_currency: "USD",
      });
      expect(settled).toMatchObject({
        ok: true,
        outcome: "DEBT",
        customer_atoms: "180",
        funded_atoms: "100",
        debt_atoms: "80",
      });
      if (!settled.ok) throw new Error("unreachable");

      const frozenWallet = await f.ledger.getWallet(proj2.id, "PTS");
      expect(frozenWallet?.freeze_reason).toBe("DEBT_EXCEEDS_CREDIT_LIMIT");

      const refundInput = {
        charge_id: settled.charge_id,
        external_ref: "ref-1",
        amount_atoms: String(amount),
        reason: "CUSTOMER_REFUND",
      };
      let pendingRefund:
        Promise<Awaited<ReturnType<typeof f.ledger.refundCharge>> | Error> | undefined;
      const walletLock = await db
        .begin(async (tx) => {
          const [blocker] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          await tx`SELECT id FROM public.wallets WHERE billing_account_id = ${proj2.id} FOR NO KEY UPDATE`;
          pendingRefund = f.ledger.refundCharge(refundInput).catch((error: Error) => error);
          const deadline = performance.now() + 2000;
          for (;;) {
            const [status] = await db<{ waiting: boolean }[]>`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
              AND ${blocker!.pid} = ANY(pg_blocking_pids(pid))
          ) AS waiting`;
            if (status?.waiting) break;
            if (performance.now() >= deadline)
              throw new Error("Refund did not reach the wallet lock");
            await Bun.sleep(10);
          }
          await tx`SELECT id FROM public.billing_charges
        WHERE id = ${settled.charge_id} FOR NO KEY UPDATE NOWAIT`;
          return true;
        })
        .catch(() => false);
      const refunded = await pendingRefund;
      expect(walletLock).toBe(true);
      expect(refunded).toMatchObject({
        replayed: false,
        refunded_atoms: String(amount),
        waived_debt_atoms: String(Math.min(amount, 80)),
        expired_atoms: "0",
      });

      const topup = await f.ledger.creditWallet({
        billing_account_id: proj2.id,
        currency: "PTS",
        external_ref: "pay-debt",
        amount_atoms: "100",
        kind: "CASH",
      });
      expect(topup.debt_collected_charges).toBe(amount < 80 ? 1 : 0);
      const afterCollect = await f.ledger.getWallet(proj2.id, "PTS");
      expect(afterCollect).toMatchObject({
        available_atoms: String(20 + amount),
        debt_atoms: "0",
        spent_atoms: String(180 - amount),
        freeze_reason: null,
      });
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    }),
);
