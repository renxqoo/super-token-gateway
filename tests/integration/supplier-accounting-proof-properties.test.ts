import { expect, test } from "bun:test";
import { supplierAccountingWriteSchema } from "@gateway/contracts";
import { createSupplierAccountingRepository, createSupplierReceiptInbox } from "@gateway/ledger";
import { createWorkerRunner } from "@gateway/worker";
import { supplierPollTokenEnvName } from "@gateway/plugin-engine/operations";
import { acquireChatHold, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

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

test("property: fresh requests starve a due receipt and a single supplier fetches only one receipt per tick", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const account_id = f.accountA.id;
    const channel_id = f.channelA.id;
    const scope = { account_id, channel_id, currency: "USD" };
    const origin = "https://supplier.example";
    const repo = createSupplierAccountingRepository(db);
    await repo.publish(
      "poll-proof",
      supplierAccountingWriteSchema.parse({
        account_id,
        channel_id,
        active: true,
        expected_revision: 0,
        poll: { currency: "USD", endpoint: origin + "/invoice", credential: "TEST" },
      }),
      "fixture",
    );
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      amount_atoms: "1000",
      external_ref: "test",
      kind: "CASH",
    });
    const ids = ["9007199254740993", "9007199254740994", "9007199254740995"];
    for (const providerId of ids) {
      const h = await acquireChatHold(
        f.ledger,
        f,
        f.billingAccount.id,
        new Date(Date.now() + 60000).toISOString(),
      );
      expect(h.res.ok).toBe(true);
      await f.ledger.markUnknown(
        h.requestId,
        new Map([[h.attemptId, providerId]]),
        undefined,
        undefined,
        undefined,
        { reason: "NO_OUTPUT" },
      );
      if (providerId === ids[0]) {
        expect(await f.ledger.claimReconciliationPoll(scope, 60000)).toMatchObject({
          provider_request_id: providerId,
        });
        await db`UPDATE public.billing_reconciliation_polls SET next_at=now()-interval '1 minute' WHERE attempt_id=${h.attemptId}`;
        await db`UPDATE public.billing_holds SET reconciliation_started_at=now()-interval '1 day' WHERE request_id=${h.requestId}`;
      }
    }
    const seen: string[] = [];
    const worker = createWorkerRunner({
      db,
      supplierPoll: {
        env: { [supplierPollTokenEnvName("TEST", channel_id, origin)]: "fixture" },
        transport: {
          async fetch(url, init) {
            const id = new URL(url).searchParams.get("request_id")!;
            seen.push(id);
            if (new Headers(init.headers).get("authorization") !== "Bearer fixture")
              return new Response(null, { status: 401 });
            return new Response(
              '{"currency":"USD","verdict":"FINAL","provider_request_id":' +
                id +
                ',"evidence_ref":"bill-' +
                id +
                '","supplier_cost_atoms":"17"}',
              { headers: { "content-type": "application/json" } },
            );
          },
        },
      },
    });
    try {
      expect((await worker.runOnce(false)).is_leader).toBe(true);
      expect(seen).toEqual(ids);
      await worker.runOnce(false);
      expect(seen).toEqual(ids);
      expect((await f.ledger.getSupplierBalance(account_id, "USD")).spent_atoms).toBe("51");
      const cases = await f.ledger.queryReconciliationCases({ filter: "review" });
      expect(cases.data).toHaveLength(3);
      expect(cases.data.filter((r) => r.overdue)).toHaveLength(1);
      expect(
        cases.data.every((r) => r.state === "UNKNOWN" && r.supplier_holds[0]?.state === "SETTLED"),
      ).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, unknown_holds: 3 });
    } finally {
      await worker.stop();
    }
  }));
