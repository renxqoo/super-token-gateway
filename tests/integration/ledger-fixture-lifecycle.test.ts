import { expect, test } from "bun:test";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([false, true])(
  "property: fixture-owned leases are returned before closing their database (case throws=%s)",
  async (shouldThrow) => {
    const expectedError = new Error("fixture case failed");
    let stateAtClose: string[] | undefined;
    const scenario = withLedgerDb(async (db) => {
      const { ledger, billingAccount, accountA, channelA } = await seedFixture(db);
      await ledger.creditWallet({
        billing_account_id: billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        amount_atoms: "1000000",
        external_ref: "fixture-cleanup",
      });
      const ids = Array.from({ length: 16 }, () => crypto.randomUUID());
      const acquired = await Promise.all(
        ids.map((requestId) =>
          ledger.acquireHold({
            request_id: requestId,
            attempt_id: crypto.randomUUID(),
            billing_account_id: billingAccount.id,
            currency: "PTS",
            model: "gpt-4o",
            operation: "chat",
            idempotency_key: null,
            fingerprint: "fixture-cleanup",
            customer_atoms: "10",
            supplier_account_id: accountA.id,
            supplier_channel_id: channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "5",
            expires_at: new Date(Date.now() + 30000).toISOString(),
          }),
        ),
      );
      expect(acquired.filter((result) => result.ok)).toHaveLength(ids.length);
      expect((await Promise.all(ids.map((id) => ledger.releaseHold(id)))).every(Boolean)).toBe(
        true,
      );
      const states = async () =>
        (
          await db<{ state: string }[]>`
        SELECT state FROM public.wallet_leases UNION ALL SELECT state FROM public.supplier_leases
      `
        ).map((row) => row.state);
      expect(await states()).toContain("ACTIVE");
      const close = db.close.bind(db);
      db.close = async (...args) => {
        try {
          stateAtClose = await states();
        } finally {
          await close(...args);
        }
      };
      if (shouldThrow) throw expectedError;
    });
    if (shouldThrow) await expect(scenario).rejects.toBe(expectedError);
    else await scenario;
    expect(stateAtClose?.length).toBeGreaterThan(0);
    expect(new Set(stateAtClose)).toEqual(new Set(["CLOSED"]));
  },
);
