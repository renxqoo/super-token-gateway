import { expect, test } from "bun:test";
import { getApiKeySpend, resetApiKeySpend } from "@gateway/ledger";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";

test.each([49, 50, 51])(
  "property: supplier-switch top-up of %i atoms honors an API key cap activated after admission",
  (delta) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const keyFields = {
        billing_account_id: f.billingAccount.id,
        name: "fallback-spend",
        verifier: "v-fallback-spend",
        prefix: "stg_fallback",
      };
      const key = await f.catalog.upsertApiKey(keyFields);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "fallback-cap-funds",
        amount_atoms: "500",
        kind: "CASH",
      });

      const requestId = crypto.randomUUID();
      const initialAttempt = crypto.randomUUID();
      const reserved = await f.ledger.acquireHold({
        request_id: requestId,
        attempt_id: initialAttempt,
        billing_account_id: f.billingAccount.id,
        api_key_id: key.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "fallback-cap",
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "31",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
      });
      expect(reserved).toMatchObject({ ok: true, held_atoms: "100" });
      await f.catalog.upsertApiKey({ ...keyFields, id: key.id, spend_limit_atoms: "50" });
      expect(await getApiKeySpend(db, key.id)).toMatchObject({
        spend_limit_atoms: "50",
        reserved_atoms: "0",
        remaining_atoms: "50",
      });

      const switched = await f.ledger.switchSupplierAttempt({
        request_id: requestId,
        failed_attempt_id: initialAttempt,
        failed_outcome: "FAILED",
        next_attempt_id: crypto.randomUUID(),
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "37",
        required_customer_atoms: String(100 + delta),
      });

      if (delta <= 50) {
        expect(switched).toMatchObject({ ok: true, held_atoms: String(100 + delta) });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
          available_atoms: String(400 - delta),
          reserved_atoms: String(100 + delta),
        });
        expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
          reserved_atoms: "0",
        });
        expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
          reserved_atoms: "37",
        });
        expect(await resetApiKeySpend(db, key.id)).toMatchObject({
          spent_atoms: "0",
          reserved_atoms: String(delta),
          remaining_atoms: String(50 - delta),
        });
      } else {
        expect(switched).toMatchObject({ ok: false, code: "key_spend_limit_exceeded" });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
          available_atoms: "400",
          reserved_atoms: "100",
        });
        expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
          reserved_atoms: "31",
        });
        expect(await f.ledger.getSupplierBalance(f.accountB.id, "USD")).toMatchObject({
          reserved_atoms: "0",
        });
      }
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await getApiKeySpend(db, key.id)).toMatchObject({
        reserved_atoms: "0",
        remaining_atoms: "50",
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "500",
        reserved_atoms: "0",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    }),
);
