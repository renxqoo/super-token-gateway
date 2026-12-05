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
            expect(later).toMatchObject({
              status: 200,
              data: {
                replayed: true,
                state: winner === "SETTLE" ? "UNKNOWN_RESOLVED" : "RELEASED",
              },
            });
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

test("symptom: a completed no-execution receipt blocks manual settlement of another supplier attempt", () =>
  withLedgerDb(async (db, dbUrl) => {
    const f = await seedFixture(db);
    const runtime = createGatewayRuntime({
      config: makeConfig({ databaseUrl: dbUrl }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "sibling-receipt-recovery",
        amount_atoms: "1000",
      });
      for (const [input, output, cost] of [
        [9, 4, 6],
        [15, 8, 14],
        [24, 3, 0],
      ] as const) {
        const requestId = crypto.randomUUID();
        const firstAttempt = crypto.randomUUID();
        const secondAttempt = crypto.randomUUID();
        const providerRequest = `old-${firstAttempt}`;
        const wallet = () => f.ledger.getWallet(f.billingAccount.id, "PTS");
        const balance = (id: string) => f.ledger.getSupplierBalance(id, "USD");
        const before = await wallet();
        const firstBefore = await balance(f.accountA.id);
        const secondBefore = await balance(f.accountB.id);
        expect(
          await f.ledger.acquireHold({
            request_id: requestId,
            attempt_id: firstAttempt,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: requestId,
            customer_atoms: "40",
            supplier_channel_id: f.channelA.id,
            supplier_account_id: f.accountA.id,
            supplier_currency: "USD",
            supplier_atoms: "20",
            customer_price_version_id: f.billingPrice.id,
            supplier_cost_version_id: f.costPrice.id,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        expect(
          await f.ledger.switchSupplierAttempt({
            request_id: requestId,
            failed_attempt_id: firstAttempt,
            failed_outcome: "UNKNOWN",
            failed_provider_request_id: providerRequest,
            next_attempt_id: secondAttempt,
            next_account_id: f.accountB.id,
            next_channel_id: f.channelB.id,
            next_currency: "USD",
            next_supplier_atoms: "30",
            next_customer_price_version_id: f.flatBillingPrice.id,
            next_supplier_cost_version_id: f.costPrice.id,
          }),
        ).toMatchObject({ ok: true });
        expect(await f.ledger.markUnknown(requestId)).toBe(true);
        const receipt = {
          request_id: requestId,
          attempt_id: firstAttempt,
          provider_request_id: providerRequest,
          account_id: f.accountA.id,
          channel_id: f.channelA.id,
          currency: "USD",
          evidence_ref: `not-executed-${firstAttempt}`,
          actor: "supplier-audit",
          verdict: "NOT_EXECUTED" as const,
        };
        const settle = {
          action: "SETTLE" as const,
          billing_price_id: f.flatBillingPrice.id,
          usage: { input_tokens: String(input), output_tokens: String(output) },
          supplier_cost_atoms: String(cost),
          reason: "verified second supplier attempt",
        };
        const resolve = () =>
          internalCall(
            runtime.internalApp,
            "POST",
            `/internal/v1/requests/${requestId}/resolve`,
            settle,
          );
        const getBilling = () => runtime.queries.getRequestBilling(requestId);
        expect(await f.ledger.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
        const held = await wallet();
        const heldFirst = await balance(f.accountA.id);
        const heldSecond = await balance(f.accountB.id);
        await expect(
          f.ledger.resolveRequest({ ...settle, request_id: requestId, actor: "finance" }),
        ).rejects.toThrow("Request already has a reconciliation receipt");
        expect(await wallet()).toEqual(held);
        expect(await balance(f.accountA.id)).toEqual(heldFirst);
        expect(await balance(f.accountB.id)).toEqual(heldSecond);
        expect((await getBilling()).charge).toBeNull();
        expect(await f.ledger.processReconciliation(10)).toEqual({ receipts: 1, waivers: 0 });
        expect(await f.ledger.submitReconciliationReceipt(receipt)).toEqual({
          status: "replayed",
          state: "APPLIED",
        });
        const afterReceipt = (await getBilling()).hold;
        expect(afterReceipt).toMatchObject({
          state: "UNKNOWN",
        });
        expect(
          afterReceipt?.supplierHolds.map(({ attempt_id, state }) => [attempt_id, state]),
        ).toEqual([
          [firstAttempt, "RELEASED"],
          [secondAttempt, "UNKNOWN"],
        ]);
        const locked = Promise.withResolvers<number>();
        const release = Promise.withResolvers<void>();
        const lock = db.begin(async (tx) => {
          const [row] = await tx`SELECT pg_backend_pid() AS pid FROM public.billing_holds
            WHERE request_id=${requestId} FOR NO KEY UPDATE`;
          locked.resolve(row.pid);
          await release.promise;
        });
        lock.catch(locked.reject);
        const pid = await locked.promise;
        const replies = Promise.all([resolve(), resolve()]);
        try {
          let waiters = 0;
          const deadline = performance.now() + 5000;
          while (waiters < 2 && performance.now() < deadline) {
            const [row] = await db`SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname=current_database() AND wait_event_type='Lock'
                AND query LIKE '%FROM public.billing_holds%' AND query LIKE '%FOR NO KEY UPDATE%'`;
            waiters = row.n;
            if (waiters < 2) await Bun.sleep(1);
          }
          expect(waiters).toBe(2);
          const [blocked] = await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND ${pid}=ANY(pg_blocking_pids(pid))) AS waiting`;
          expect(blocked.waiting).toBe(true);
        } finally {
          release.resolve();
          await lock;
          await replies.catch(() => undefined);
        }
        const responses = await replies;
        expect(
          responses.map(({ status }) => status),
          JSON.stringify(responses),
        ).toEqual([200, 200]);
        expect(responses.map(({ data }) => data.replayed).sort()).toEqual([false, true]);
        expect(responses.map(({ data }) => data.state)).toEqual([
          "UNKNOWN_RESOLVED",
          "UNKNOWN_RESOLVED",
        ]);
        const billing = await getBilling();
        expect(billing.charge).toMatchObject({
          selectedAttemptId: secondAttempt,
          billingPriceId: f.flatBillingPrice.id,
          customerAtoms: String(input + output),
          supplierCostAtoms: String(cost),
          usage: settle.usage,
        });
        expect(
          billing.hold?.supplierHolds.map(({ attempt_id, state }) => [attempt_id, state]),
        ).toEqual([
          [firstAttempt, "RELEASED"],
          [secondAttempt, "SETTLED"],
        ]);
        expect(await balance(f.accountA.id)).toMatchObject({
          reserved_atoms: firstBefore.reserved_atoms,
          spent_atoms: firstBefore.spent_atoms,
        });
        expect(await balance(f.accountB.id)).toMatchObject({
          reserved_atoms: secondBefore.reserved_atoms,
          spent_atoms: String(BigInt(secondBefore.spent_atoms) + BigInt(cost)),
        });
        expect(await wallet()).toMatchObject({
          reserved_atoms: before!.reserved_atoms,
          spent_atoms: String(BigInt(before!.spent_atoms) + BigInt(input + output)),
        });
        const [finalized] = await db`SELECT
          (SELECT count(*)::int FROM public.billing_charges WHERE request_id=${requestId}) AS charges,
          (SELECT count(*)::int FROM public.billing_resolutions WHERE request_id=${requestId}) AS resolutions,
          (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${requestId} AND kind='billing.settled') AS events`;
        expect(finalized).toEqual({ charges: 1, resolutions: 1, events: 1 });
        expect(await f.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      }
    } finally {
      await runtime.close();
    }
  }));
