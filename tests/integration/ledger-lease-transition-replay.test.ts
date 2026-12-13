import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const transitions = [
  ["release", "release", "RELEASED", true],
  ["unknown", "unknown", "UNKNOWN", false],
  ["unknown", "release", "UNKNOWN", true],
  ["release", "unknown", "RELEASED", false],
  ["sweep", "release", "UNKNOWN", true],
  ["sweep", "unknown", "UNKNOWN", false],
  ["unknown", "resolve", "UNKNOWN", true],
  ["sweep", "resolve", "UNKNOWN", true],
  ["unknown", "settle", "UNKNOWN", true],
  ["sweep", "settle", "UNKNOWN", true],
  ["settle", "release", "SETTLED", false],
  ["settle", "unknown", "SETTLED", false],
  ["lost-release", "release", "RELEASED", true],
  ["switch-top-up", "unknown", "HELD", true],
  ["switch-top-up", "release", "HELD", true],
  ["switch-unknown", "unknown", "HELD", true],
  ["switch-unknown", "release", "HELD", true],
  ["partial-settle", "release", "SETTLED", false],
  ["partial-settle", "unknown", "SETTLED", false],
] as const;

test.each(transitions)(
  "symptom: %s followed by %s removes a different open hold from its lease before the first notification",
  (initial, duplicate, committedState, duplicateResult) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "transition-replay",
        amount_atoms: "100000000",
      });
      const committed = Promise.withResolvers<void>();
      const notify = Promise.withResolvers<void>();
      let parkNext = false;
      async function parkAfterCommit(query: PromiseLike<unknown>) {
        const result = await query;
        committed.resolve();
        await notify.promise;
        if (initial === "lost-release") throw new Error("Lost release result after commit");
        return result;
      }
      const controlledDb = new Proxy(db, {
        apply(target, receiver, args) {
          const query: PromiseLike<unknown> = Reflect.apply(target, receiver, args);
          if (!parkNext || initial !== "settle") return query;
          const template = args[0];
          if (
            !Array.isArray(template) ||
            !String(template[0]).includes("public.commit_leased_batch")
          )
            return query;
          parkNext = false;
          return parkAfterCommit(query);
        },
        get(target, property, receiver) {
          if (property !== "begin") return Reflect.get(target, property, receiver);
          return (...args: unknown[]) => {
            const query: Promise<unknown> = Reflect.apply(target.begin, target, args);
            if (!parkNext || initial === "settle") return query;
            parkNext = false;
            return parkAfterCommit(query);
          };
        },
      });
      const ledger = createLedgerEngine(controlledDb, {
        leaseIdleReleaseMs: 60_000,
        leaseTtlMs: 60_000,
      });
      const reserve = async () => {
        const requestId = crypto.randomUUID();
        const attemptId = crypto.randomUUID();
        expect(
          await ledger.acquireHold({
            request_id: requestId,
            attempt_id: attemptId,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: requestId,
            customer_atoms: "200",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "100",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        return { requestId, attemptId };
      };
      const saved = async (id: string) => {
        const [row] = await db<
          { state: string; wallet_lease_id: string | null; supplier_lease_id: string | null }[]
        >`
          SELECT state, wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id = ${id}
        `;
        return row!;
      };
      const settle = (
        { requestId, attemptId }: Awaited<ReturnType<typeof reserve>>,
        channelId = f.channelA.id,
      ) =>
        ledger.commitTerminal({
          request_id: requestId,
          selected_attempt_id: attemptId,
          channel_id: channelId,
          billing_price_id: f.flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
          billing_basis: "PROVIDER_USAGE",
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
          usage: { input_tokens: "60", output_tokens: "40" },
        });
      async function transition(
        action: (typeof transitions)[number][0 | 1],
        hold: Awaited<ReturnType<typeof reserve>>,
      ) {
        if (action === "switch-top-up" || action === "switch-unknown") {
          const topUp = action === "switch-top-up";
          const supplier = topUp ? f.channelA : f.channelB;
          return (
            await ledger.switchSupplierAttempt({
              request_id: hold.requestId,
              failed_attempt_id: hold.attemptId,
              failed_outcome: topUp ? "FAILED" : "UNKNOWN",
              next_attempt_id: crypto.randomUUID(),
              next_account_id: supplier.account_id,
              next_channel_id: supplier.id,
              next_currency: "USD",
              next_supplier_atoms: "101",
              ...(topUp ? { required_customer_atoms: "201" } : {}),
            })
          ).ok;
        }
        if (action === "settle" || action === "partial-settle")
          return (await settle(hold, action === "partial-settle" ? f.channelB.id : f.channelA.id))
            .ok;
        const id = hold.requestId;
        if (action === "sweep") return (await ledger.sweepTimedOutHolds()) === 1;
        if (action === "resolve")
          return (
            (
              await ledger.resolveRequest({
                request_id: id,
                action: "RELEASE",
                actor: "fixture",
                reason: "Confirmed no charge",
              })
            ).state === "RELEASED"
          );
        return action === "unknown" ? ledger.markUnknown(id) : ledger.releaseHold(id);
      }
      let pending: Promise<boolean> | undefined;
      try {
        const warm = await Promise.all(Array.from({ length: 16 }, reserve));
        for (const { requestId } of warm) expect(await ledger.releaseHold(requestId)).toBe(true);
        const target = await reserve();
        const bystander = await reserve();
        const originalLeases = await saved(bystander.requestId);
        expect(originalLeases.wallet_lease_id).toBeTruthy();
        expect(originalLeases.supplier_lease_id).toBeTruthy();
        expect(await saved(target.requestId)).toEqual(originalLeases);

        if (initial === "partial-settle") {
          const next = crypto.randomUUID();
          expect(
            await ledger.switchSupplierAttempt({
              request_id: target.requestId,
              failed_attempt_id: target.attemptId,
              failed_outcome: "FAILED",
              next_attempt_id: next,
              next_account_id: f.accountB.id,
              next_channel_id: f.channelB.id,
              next_currency: "USD",
              next_supplier_atoms: "101",
            }),
          ).toMatchObject({ ok: true });
          target.attemptId = next;
          expect(await saved(target.requestId)).toMatchObject({
            wallet_lease_id: originalLeases.wallet_lease_id,
            supplier_lease_id: null,
          });
        }
        if (initial === "sweep")
          await db`UPDATE public.billing_holds SET expires_at = now() - interval '1 second'
          WHERE request_id = ${target.requestId}`;
        parkNext = true;
        pending = transition(initial, target);
        await Promise.race([
          committed.promise,
          pending.then(() => {
            throw new Error("First transaction did not pause after committing");
          }),
        ]);
        expect((await saved(target.requestId)).state).toBe(committedState);
        expect(await transition(duplicate, target)).toBe(duplicateResult);
        const probe = await reserve();
        expect(await saved(probe.requestId)).toEqual(originalLeases);
        notify.resolve();
        if (initial === "lost-release") {
          await expect(pending).rejects.toThrow("Lost release result after commit");
        } else {
          expect(await pending).toBe(true);
        }
        const fresh = await reserve();
        const reuse = await saved(fresh.requestId);
        if (initial === "lost-release") {
          expect(reuse.wallet_lease_id).not.toBe(originalLeases.wallet_lease_id);
          expect(reuse.supplier_lease_id).not.toBe(originalLeases.supplier_lease_id);
        } else {
          expect(reuse).toEqual(originalLeases);
        }
        expect(await ledger.releaseHold(fresh.requestId)).toBe(true);
        expect(await saved(bystander.requestId)).toEqual(originalLeases);
        expect(await ledger.releaseHold(probe.requestId)).toBe(true);
        expect(await ledger.releaseHold(target.requestId)).toBe(
          initial !== "settle" && initial !== "partial-settle" && duplicate !== "settle",
        );
        expect(await settle(bystander)).toMatchObject({
          ok: true,
          customer_atoms: "100",
          supplier_cost_atoms: "50",
        });
        expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        notify.resolve();
        await pending?.catch(() => undefined);
        await ledger.drain();
      }
    }),
);

test.each(["FAILED", "UNKNOWN"] as const)(
  "symptom: drain completes while a queued %s switch still has a database transaction",
  (outcome) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "draining-switch",
        amount_atoms: "1000",
      });
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      let beforeCommit = 0;
      const controlled = new Proxy(db, {
        get(target, property, receiver) {
          if (property !== "begin") return Reflect.get(target, property, receiver);
          return (...args: unknown[]) => {
            const begin = () => Reflect.apply(target.begin, target, args) as Promise<unknown>;
            if (beforeCommit === 0 || --beforeCommit !== 0) return begin();
            entered.resolve();
            return resume.promise.then(begin);
          };
        },
      });
      const ledger = createLedgerEngine(controlled, { enableLeases: false });
      const requestId = crypto.randomUUID();
      const first = crypto.randomUUID();
      const next = crypto.randomUUID();
      expect(
        await ledger.acquireHold({
          request_id: requestId,
          attempt_id: first,
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: requestId,
          customer_atoms: "200",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "100",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ ok: true });
      beforeCommit = outcome === "FAILED" ? 2 : 1;
      const switched = ledger.switchSupplierAttempt({
        request_id: requestId,
        failed_attempt_id: first,
        failed_outcome: outcome,
        next_attempt_id: next,
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "101",
      });
      let drain: Promise<void> | undefined;
      try {
        await Promise.race([
          entered.promise,
          switched.then(() => {
            throw new Error("No pending supplier transaction");
          }),
        ]);
        let drained = false;
        drain = ledger.drain().then(() => {
          drained = true;
        });
        const [row] = await db<{ attempt: string }[]>`
          SELECT a->>'attempt_id' AS attempt FROM public.billing_holds h,
            jsonb_array_elements(h.supplier_holds) a
          WHERE h.request_id = ${requestId} AND a->>'state' = 'HELD'
        `;
        await new Promise<void>((done) => setImmediate(done));
        expect(row?.attempt).toBe(first);
        expect(drained).toBe(false);
        resume.resolve();
        await drain;
        expect(await switched).toMatchObject({ ok: true });
        const [replaced] = await db<{ attempt: string }[]>`
          SELECT a->>'attempt_id' AS attempt FROM public.billing_holds h,
            jsonb_array_elements(h.supplier_holds) a
          WHERE h.request_id = ${requestId} AND a->>'state' = 'HELD'
        `;
        expect(replaced?.attempt).toBe(next);
      } finally {
        resume.resolve();
        await Promise.allSettled([switched, drain]);
        await ledger.releaseHold(requestId);
        await ledger.drain();
      }
      expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);
