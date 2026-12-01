import { test, expect } from "bun:test";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
import { internalCall, makeConfig } from "./smart-routing-fixture.ts";
import { createGatewayRuntime } from "@gateway/gateway";
import { createLedgerEngine } from "@gateway/ledger";

test("request resolution audit, monies and Outbox commit once across failed writes and competing retries", () =>
  withLedgerDb(async (db, dbUrl) => {
    const f = await seedFixture(db),
      ledger = createLedgerEngine(db, { enableLeases: false });
    const runtime = createGatewayRuntime({
      config: makeConfig({ databaseUrl: dbUrl }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      await ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "recovery",
        amount_atoms: "10000",
      });
      await db`ALTER TABLE public.billing_resolutions ADD CONSTRAINT audit_write_blocked CHECK(reason<>'audit write blocked')`;
      let cases = 0,
        failureRollbacks = 0,
        replays = 0;
      for (const unknownVia of ["ledger", "sweep"] as const) {
        for (const held of [13, 53]) {
          for (const winner of ["SETTLE", "RELEASE"] as const) {
            const id = crypto.randomUUID(),
              attempt = crypto.randomUUID(),
              paid = held - 3,
              supplier = Math.ceil(paid / 2);
            const wallet = () => ledger.getWallet(f.billingAccount.id, "PTS");
            const pre = await wallet();
            const vendorBefore = await ledger.getSupplierBalance(f.accountA.id, "USD");
            const hold = await ledger.acquireHold({
              request_id: id,
              attempt_id: attempt,
              billing_account_id: f.billingAccount.id,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: id,
              customer_atoms: String(held),
              supplier_channel_id: f.channelA.id,
              supplier_account_id: f.accountA.id,
              supplier_currency: "USD",
              supplier_atoms: String(held),
              supplier_cost_version_id: f.costPrice.id,
              customer_price_version_id: f.flatBillingPrice.id,
              expires_at: new Date(Date.now() + 60000).toISOString(),
            });
            expect(hold.ok).toBe(true);
            if (unknownVia === "ledger") expect(await ledger.markUnknown(id)).toBe(true);
            else {
              await db`UPDATE public.billing_holds SET expires_at=now()-interval '1 minute' WHERE request_id=${id}`;
              expect(await ledger.sweepTimedOutHolds(3)).toBe(1);
              expect(await ledger.sweepTimedOutHolds(3)).toBe(0);
            }
            const set = {
              action: "SETTLE" as const,
              billing_price_id: f.flatBillingPrice.id,
              supplier_cost_version_id: f.costPrice.id,
              usage: { input_tokens: String(paid), output_tokens: "0" },
              supplier_cost_atoms: String(supplier),
            };
            const rel = { action: "RELEASE" as const };
            const action = winner === "SETTLE" ? set : rel,
              opposite = winner === "SETTLE" ? rel : set;
            const summary = async () => {
              const [s] =
                await db`SELECT state,(SELECT count(*)::int FROM public.billing_resolutions WHERE request_id=${id}) AS decisions,(SELECT count(*)::int FROM public.billing_charges WHERE request_id=${id}) AS charges,(SELECT count(*)::int FROM public.outbox_events WHERE request_id=${id}) AS events FROM public.billing_holds WHERE request_id=${id}`;
              return { ...s };
            };
            const locked = await wallet(),
              vendorLocked = await ledger.getSupplierBalance(f.accountA.id, "USD");
            expect((await summary()).state).toBe("UNKNOWN");
            const preFailure = await summary();
            await expect(
              ledger.resolveRequest({
                request_id: id,
                ...action,
                actor: "operator",
                reason: "audit write blocked",
              }),
            ).rejects.toThrow("audit_write_blocked");
            expect(await summary()).toEqual(preFailure);
            expect(await wallet()).toEqual(locked);
            expect(await ledger.getSupplierBalance(f.accountA.id, "USD")).toEqual(vendorLocked);
            failureRollbacks++;
            const call = (input: typeof action) =>
              internalCall(runtime.internalApp, "POST", `/internal/v1/requests/${id}/resolve`, {
                ...input,
                reason: "finance checked",
              });
            const replies = await Promise.all([call(action), call(action)]);
            expect(replies.map((r) => r.status)).toEqual([200, 200]);
            expect(replies.map((r) => r.data.replayed).sort()).toEqual([false, true]);
            const later = await call(opposite);
            expect(later).toMatchObject({ status: 200, data: { replayed: true, state: winner } });
            replays += 2;
            const result = await summary();
            expect(result.decisions).toBe(1);
            expect(result.charges).toBe(winner === "SETTLE" ? 1 : 0);
            const decisions =
              await db`SELECT action,reason FROM public.billing_resolutions WHERE request_id=${id}`;
            expect([...decisions]).toEqual([{ action: winner, reason: "finance checked" }]);
            const notices =
              await db`SELECT kind FROM public.outbox_events WHERE request_id=${id} AND kind='billing.settled'`;
            expect(notices.length).toBe(winner === "SETTLE" ? 1 : 0);
            const post = await wallet(),
              vendor = await ledger.getSupplierBalance(f.accountA.id, "USD");
            expect(BigInt(post!.spent_atoms) - BigInt(pre!.spent_atoms)).toBe(
              winner === "SETTLE" ? BigInt(paid) : 0n,
            );
            expect(post!.reserved_atoms).toBe(pre!.reserved_atoms);
            expect(BigInt(vendor.spent_atoms) - BigInt(vendorBefore.spent_atoms)).toBe(
              winner === "SETTLE" ? BigInt(supplier) : 0n,
            );
            expect(vendor.reserved_atoms).toBe(vendorBefore.reserved_atoms);
            expect(await ledger.auditConservation()).toMatchObject({
              ok: true,
              open_holds: 0,
              unknown_holds: 0,
            });
            cases++;
          }
        }
      }
    } finally {
      await runtime.close();
      await ledger.drain();
    }
  }));
