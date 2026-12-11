import { expect, test } from "bun:test";
import { supplierAccountingWriteSchema } from "@gateway/contracts";
import { createSupplierAccountingRepository, createSupplierReceiptInbox } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([
  ["provider", false],
  ["provider", true],
  ["evidence", false],
  ["evidence", true],
] as const)(
  "property: independent currencies can share %s identity in one channel (reverse %p)",
  (same, reverse) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.rechargeSupplier({
        account_id: f.accountA.id,
        currency: "EUR",
        external_ref: "eur-supply",
        amount_atoms: "1000",
      });
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        amount_atoms: "1000",
        external_ref: "fiat-scope",
        kind: "CASH",
      });
      const evidence = [];
      for (const currency of reverse ? ["EUR", "USD"] : ["USD", "EUR"]) {
        const request_id = crypto.randomUUID();
        const attempt_id = crypto.randomUUID();
        const provider_request_id =
          same === "provider" ? "shared-provider" : currency + "-provider";
        expect(
          await f.ledger.acquireHold({
            request_id,
            attempt_id,
            billing_account_id: f.billingAccount.id,
            fingerprint: request_id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            customer_atoms: "100",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: currency,
            supplier_atoms: "40",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        expect(
          await f.ledger.markUnknown(request_id, new Map([[attempt_id, provider_request_id]])),
        ).toBe(true);
        evidence.push({
          account_id: f.accountA.id,
          channel_id: f.channelA.id,
          currency,
          evidence_ref: same === "evidence" ? "shared-evidence" : currency + "-evidence",
          provider_request_id,
          actor: "supplier-scope-test",
          verdict: "FINAL" as const,
          supplier_cost_atoms: currency === "USD" ? "9" : "17",
        });
      }
      for (const receipt of evidence)
        expect(await f.ledger.submitDiscoveredSupplierReceipt(receipt)).toEqual({
          status: "accepted",
        });
      expect(await f.ledger.processReconciliation(2)).toEqual({ receipts: 2, waivers: 0 });
      for (const receipt of evidence)
        expect(await f.ledger.submitDiscoveredSupplierReceipt(receipt)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
      expect(await f.ledger.processReconciliation(2)).toEqual({ receipts: 0, waivers: 0 });
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("9");
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "EUR")).spent_atoms).toBe("17");
    }),
);

test("property: the production Worker advances the claimed page only after durably admitting its receipts", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account_id = f.accountA.id;
    const source = "page-proof";
    const repo = createSupplierAccountingRepository(db);
    expect(
      await repo.publish(
        source,
        supplierAccountingWriteSchema.parse({
          account_id,
          channel_id: f.channelA.id,
          active: true,
          expected_revision: 0,
          poll: {
            currency: "USD",
            endpoint: "https://supplier.example/receipts",
            credential: "TEST",
            page: { items_path: "rows", next_cursor_path: "after" },
          },
        }),
        "page-proof",
      ),
    ).toEqual({ status: "published", revision: 1 });
    const claims = await Promise.all([
      repo.claimPollPage(source, 1, 60_000),
      repo.claimPollPage(source, 1, 60_000),
    ]);
    expect(claims.filter(Boolean)).toEqual([{ cursor: null }]);
    const batch = {
      account_id,
      source,
      revision: 1,
      currency: "USD",
      items: [
        { provider_request_id: "page-req", evidence_ref: "page-receipt", supplier_cost_atoms: "7" },
      ],
      page: { previous: null, next: "after-first" },
    };
    const roles = await Bun.file(new URL("../../infra/postgres/roles.sql", import.meta.url)).text();
    const worker = await db.reserve();
    try {
      await worker.unsafe(
        roles.replace(/^\\set .*$/gm, "").replace(/^SELECT format\(.*\\gexec$/gm, ""),
      );
      await worker`SET ROLE stg_worker`;
      const inbox = createSupplierReceiptInbox(worker, f.ledger);
      expect(await inbox.receiveBatch({ ...batch, revision: 2 })).toEqual({
        status: "source_changed",
      });
      expect(await inbox.receiveBatch({ ...batch, page: { previous: null, next: null } })).toEqual({
        status: "received",
        results: [{ evidence_ref: "page-receipt", status: "accepted" }],
      });
      expect(await inbox.receiveBatch(batch)).toEqual({
        status: "received",
        results: [{ evidence_ref: "page-receipt", status: "replayed" }],
      });
      expect(await inbox.receiveBatch(batch)).toEqual({ status: "cursor_changed" });
    } finally {
      await worker`RESET ROLE`;
      worker.release();
    }
    expect(
      await db`SELECT cursor FROM public.supplier_accounting_poll_status WHERE source = ${source} AND revision = 1`,
    ).toEqual([{ cursor: "after-first" }]);
    expect(
      await db`SELECT provider_request_id, status FROM public.supplier_receipt_inbox WHERE source = ${source}`,
    ).toEqual([{ provider_request_id: "page-req", status: "PENDING" }]);
    expect((await f.ledger.getSupplierBalance(account_id, "USD")).spent_atoms).toBe("0");
  }));
