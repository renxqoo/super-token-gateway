import { expect, test } from "bun:test";
import { until, verifyNoOutputReview } from "../../scripts/verify-production-checks.ts";
import { seedFixture, withLedgerDb, acquireChatHold } from "./ledger-fixture.ts";

test("symptom: the production drill reports a failed reconciliation when another Worker still owns the receipt", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const id = f.billingAccount.id;
    await f.ledger.creditWallet({
      billing_account_id: id,
      kind: "CASH",
      currency: "PTS",
      amount_atoms: "1000",
      external_ref: "receipt-race",
    });
    const held = await acquireChatHold(
      f.ledger,
      f,
      id,
      new Date(Date.now() + 60000).toISOString(),
      {
        customer_price_version_id: f.flatBillingPrice.id,
        supplier_cost_version_id: f.costPrice.id,
      },
    );
    expect(held.res.ok).toBe(true);
    const { requestId, attemptId } = held;
    const providerRequestId = crypto.randomUUID();
    expect(
      await f.ledger.markUnknown(
        requestId,
        new Map([[attemptId, providerRequestId]]),
        undefined,
        undefined,
        undefined,
        { reason: "NO_OUTPUT" },
      ),
    ).toBe(true);
    const reader = await db.reserve();
    let first: ReturnType<typeof f.ledger.processReconciliation> | undefined;
    let blocker: Promise<unknown> | undefined;
    try {
      const [observer] = await reader`SELECT pg_backend_pid() AS pid`;
      await verifyNoOutputReview(
        reader,
        db,
        {
          requestId,
          action: "RELEASE",
          accountId: f.accountA.id,
          channelId: f.channelA.id,
          providerRequestId,
          billingPriceId: f.flatBillingPrice.id,
        },
        async (receipt) => {
          expect(
            await f.ledger.submitReconciliationReceipt({ ...receipt, actor: "finance" }),
          ).toMatchObject({ status: "accepted" });
          const skipped = Promise.withResolvers<void>();
          blocker = db.begin(async (tx) => {
            const [lock] =
              await tx`SELECT pg_backend_pid() AS pid FROM public.billing_reconciliation_receipts
            WHERE request_id=${requestId}::uuid FOR UPDATE`;
            first = f.ledger.processReconciliation(1);
            await until(
              async () =>
                (
                  await db`SELECT 1 FROM pg_stat_activity WHERE ${lock!.pid}::int=ANY(pg_blocking_pids(pid))`
                ).length
                  ? true
                  : undefined,
              "first Worker to lock the hold",
            );
            expect(await f.ledger.processReconciliation(1)).toMatchObject({ receipts: 0 });
            const [previous] =
              await db`SELECT query_start::text AS observed FROM pg_stat_activity WHERE pid=${observer!.pid}`;
            skipped.resolve();
            await until(
              async () =>
                (
                  await db`SELECT 1 FROM pg_stat_activity
            WHERE pid=${observer!.pid} AND query_start>${previous!.observed}::timestamptz AND state='idle'`
                ).length
                  ? true
                  : undefined,
              "drill to read the uncommitted receipt state",
            );
          });
          await Promise.race([skipped.promise, blocker]);
        },
        (decision) =>
          f.ledger.resolveRequest({ ...decision, actor: "finance", request_id: requestId }),
      );
      await blocker;
      expect(await first).toMatchObject({ receipts: 1 });
      expect(await f.ledger.getWallet(id, "PTS")).toMatchObject({
        spent_atoms: "0",
        reserved_atoms: "0",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        spent_atoms: "7",
        reserved_atoms: "0",
      });
    } finally {
      await Promise.allSettled([first, blocker]);
      reader.release();
    }
  }));
