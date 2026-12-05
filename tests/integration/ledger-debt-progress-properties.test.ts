import { expect, test } from "bun:test";
import { createLedgerQueries } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([32, 35])("symptom: %i older incompatible debts starve a payable charge", (older) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { ledger, billingAccount, flatBillingPrice } = f;
    const credit = (atoms: number, models: string[] = []) =>
      ledger.creditWallet({
        billing_account_id: billingAccount.id,
        currency: "PTS",
        external_ref: crypto.randomUUID(),
        amount_atoms: String(atoms),
        kind: "CASH",
        models,
      });
    await credit(older + 1);
    const requests = [];
    for (let index = 0; index <= older; index++) {
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      const model = index === older ? "payable-model" : "gpt-4o";
      expect(
        await ledger.acquireHold({
          request_id: requestId,
          attempt_id: attemptId,
          billing_account_id: billingAccount.id,
          currency: "PTS",
          model,
          operation: "chat",
          idempotency_key: null,
          fingerprint: requestId,
          customer_atoms: "1",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "1",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ ok: true });
      requests.push({ requestId, attemptId });
    }
    for (const { requestId, attemptId } of requests) {
      expect(
        await ledger.commitTerminal({
          request_id: requestId,
          selected_attempt_id: attemptId,
          channel_id: f.channelA.id,
          billing_price_id: flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          billing_pricing: { currency: "PTS", rates: flatBillingPrice.rates },
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
          billing_basis: "PROVIDER_USAGE",
          usage: { input_tokens: "2", output_tokens: "0" },
        }),
      ).toMatchObject({ ok: true, debt_atoms: "1" });
    }
    const before = await ledger.getWallet(billingAccount.id, "PTS");
    expect(before).toMatchObject({ debt_atoms: String(older + 1), available_atoms: "0" });
    expect(await credit(1, ["payable-model"])).toMatchObject({
      available_atoms: "0",
      debt_collected_charges: 1,
    });
    expect(await ledger.getWallet(billingAccount.id, "PTS")).toMatchObject({
      debt_atoms: String(older),
      available_atoms: "0",
    });
    const billing = createLedgerQueries(db);
    expect((await billing.getRequestBilling(requests[older]!.requestId)).charge).toMatchObject({
      fundedAtoms: "2",
      debtAtoms: "0",
    });
    expect((await billing.getRequestBilling(requests[0]!.requestId)).charge).toMatchObject({
      debtAtoms: "1",
    });
    expect((await ledger.auditConservation()).ok).toBe(true);
  }),
);

test.each([1, 2])(
  "symptom: %i wallets without cash block a payable wallet in a limited sweep",
  (blockers) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const accounts = [];
      for (let index = 0; index <= blockers; index++) {
        const account = await f.catalog.upsertBillingAccount({
          name: `sweep-${index}`,
          currency: "PTS",
          rpm: 100,
          tpm: 1000,
          concurrency: 10,
        });
        const wallet = await f.ledger.creditWallet({
          billing_account_id: account.id,
          currency: "PTS",
          kind: "CASH",
          amount_atoms: "1",
          external_ref: "initial",
        });
        const requestId = crypto.randomUUID();
        expect(
          await f.ledger.acquireHold({
            request_id: requestId,
            attempt_id: crypto.randomUUID(),
            billing_account_id: account.id,
            currency: "PTS",
            model: "gpt-4o",
            operation: "chat",
            idempotency_key: null,
            fingerprint: requestId,
            customer_atoms: "1",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "1",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        expect(
          await f.ledger.adjustWallet({
            billing_account_id: account.id,
            currency: "PTS",
            external_ref: "forced",
            delta_atoms: "-1",
            force_debt: true,
            reason: "Account receivable",
          }),
        ).toMatchObject({ debt_atoms: "1", available_atoms: "0" });
        accounts.push({ accountId: account.id, walletId: wallet.wallet_id, requestId });
      }
      accounts.sort((left, right) => left.walletId.localeCompare(right.walletId));
      const payable = accounts.pop()!;
      for (const { accountId } of accounts) {
        await f.ledger.creditWallet({
          billing_account_id: accountId,
          currency: "PTS",
          kind: "GRANT",
          amount_atoms: "1",
          external_ref: "grant",
        });
      }
      expect(await f.ledger.releaseHold(payable.requestId)).toBe(true);
      expect(await f.ledger.getWallet(payable.accountId, "PTS")).toMatchObject({
        debt_atoms: "1",
        available_atoms: "1",
      });
      expect(await f.ledger.collectAllDebts(1)).toBe(1);
      expect(await f.ledger.getWallet(payable.accountId, "PTS")).toMatchObject({
        debt_atoms: "0",
        available_atoms: "0",
      });
      for (const { accountId } of accounts)
        expect(await f.ledger.getWallet(accountId, "PTS")).toMatchObject({
          debt_atoms: "1",
          available_atoms: "1",
        });
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    }),
);
