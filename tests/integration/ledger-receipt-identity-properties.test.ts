import { expect, test } from "bun:test";
import { createLedgerEngine, migrate } from "@gateway/ledger";
import { createWorkerRunner } from "@gateway/worker";
import { migrateGatewayThrough, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

test.each([
  { conflict: "provider ID", applyFirst: false, overlaps: 1 },
  { conflict: "evidence reference", applyFirst: true, overlaps: 1 },
  { conflict: "both identifiers on different requests", applyFirst: false, overlaps: 1 },
  { conflict: "both identifiers on different requests", applyFirst: false, overlaps: 2 },
  { conflict: "both identifiers on different requests", applyFirst: false, overlaps: 3 },
] as const)(
  "symptom: $overlaps incoming $conflict disputes leave requests eligible for automated or manual disposition",
  ({ conflict, applyFirst, overlaps }) =>
    withLedgerDb(
      async (db) => {
        const f = await seedFixture(db);
        const worker = createLedgerEngine(db, { enableLeases: false });
        const initialRunner = overlaps > 1 ? createWorkerRunner({ db }) : undefined;
        const replacementRunner = initialRunner ? createWorkerRunner({ db }) : undefined;
        try {
          if (initialRunner)
            expect(await initialRunner.runOnce(false)).toMatchObject({ is_leader: true });
          await f.ledger.creditWallet({
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            kind: "CASH",
            external_ref: "receipt-identities",
            amount_atoms: "1000",
          });
          const authorize = async (providerRequest: string, evidenceRef: string, cost: string) => {
            const request = crypto.randomUUID(),
              attempt = crypto.randomUUID();
            expect(
              await f.ledger.acquireHold({
                request_id: request,
                attempt_id: attempt,
                billing_account_id: f.billingAccount.id,
                currency: "PTS",
                operation: "chat",
                model: "gpt-4o",
                idempotency_key: null,
                fingerprint: request,
                customer_atoms: "100",
                supplier_channel_id: f.channelA.id,
                supplier_account_id: f.accountA.id,
                supplier_currency: "USD",
                supplier_atoms: "40",
                customer_price_version_id: f.flatBillingPrice.id,
                supplier_cost_version_id: f.costPrice.id,
                expires_at: new Date(Date.now() + 60_000).toISOString(),
              }),
            ).toMatchObject({ ok: true });
            expect(await f.ledger.markUnknown(request, new Map([[attempt, providerRequest]]))).toBe(
              true,
            );
            return {
              request_id: request,
              attempt_id: attempt,
              provider_request_id: providerRequest,
              evidence_ref: evidenceRef,
              account_id: f.accountA.id,
              channel_id: f.channelA.id,
              currency: "USD",
              actor: "test-finance",
              verdict: "FINAL" as const,
              supplier_cost_atoms: cost,
              customer_usage: { input_tokens: "15", output_tokens: "10" },
            };
          };
          const first = await authorize("provider-one", "evidence-one", "19");
          const another =
            conflict === "both identifiers on different requests"
              ? await authorize("provider-two", "evidence-two", "23")
              : undefined;
          const disputed = await authorize(
            conflict === "evidence reference" ? "provider-three" : first.provider_request_id,
            conflict === "provider ID" ? "evidence-three" : (another ?? first).evidence_ref,
            "27",
          );
          const related = await Promise.all(
            Array.from({ length: overlaps - 1 }, () =>
              authorize(disputed.provider_request_id, disputed.evidence_ref, "29"),
            ),
          );
          const eligible = await authorize("provider-unrelated", "evidence-unrelated", "0");
          const pending = initialRunner
            ? await authorize("provider-pending", "evidence-pending", "31")
            : undefined;
          if (applyFirst) {
            await db`INSERT INTO public.billing_reconciliation_receipts
          (request_id, attempt_id, provider_request_id, evidence_ref, account_id, channel_id, currency, actor, verdict,
           supplier_cost_atoms, customer_usage, customer_actor)
          VALUES (${first.request_id}, ${first.attempt_id}, ${first.provider_request_id}, ${first.evidence_ref}, ${first.account_id},
           ${first.channel_id}, ${first.currency}, ${first.actor}, ${first.verdict}, ${first.supplier_cost_atoms}::numeric,
           ${first.customer_usage}::jsonb, ${first.actor})`;
            await migrate(db);
          } else {
            expect(await f.ledger.submitReconciliationReceipt(first)).toEqual({
              status: "accepted",
            });
          }
          if (another)
            expect(await f.ledger.submitReconciliationReceipt(another)).toEqual({
              status: "accepted",
            });
          const submitDuplicates = () =>
            Promise.all([
              worker.submitReconciliationReceipt(disputed),
              f.ledger.submitReconciliationReceipt(disputed),
            ]);
          const conflictResults: Awaited<ReturnType<typeof submitDuplicates>> = [
            { status: "receipt_conflict" },
            { status: "receipt_conflict" },
          ];
          if (applyFirst) {
            const locked = Promise.withResolvers<void>();
            const unlock = Promise.withResolvers<void>();
            const blocker = db.begin(async (tx) => {
              await tx`SELECT 1 FROM public.billing_reconciliation_receipts WHERE attempt_id=${first.attempt_id} FOR UPDATE`;
              locked.resolve();
              await unlock.promise;
            });
            blocker.catch(locked.reject);
            await locked.promise;
            const waitForReceiptLock = async (statement: string) => {
              const deadline = performance.now() + 5000;
              while (performance.now() < deadline) {
                const [row] = await db`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
                  WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE ${statement}) AS blocked`;
                if (row.blocked) return;
                await Bun.sleep(2);
              }
              throw new Error(`Reconciliation did not wait for ${statement}`);
            };
            const applied = worker.processReconciliation(5);
            let duplicates: ReturnType<typeof submitDuplicates> | undefined;
            try {
              await waitForReceiptLock(
                "%SELECT%FROM public.billing_reconciliation_receipts%FOR NO KEY UPDATE%",
              );
              duplicates = submitDuplicates();
              await waitForReceiptLock(
                "%UPDATE public.billing_reconciliation_receipts%state='REVIEW'%",
              );
            } finally {
              unlock.resolve();
              await Promise.allSettled([blocker, applied, duplicates]);
            }
            await blocker;
            expect(await applied).toEqual({ receipts: 1, waivers: 0 });
            expect(await duplicates).toEqual(conflictResults);
          } else {
            expect(await submitDuplicates()).toEqual(conflictResults);
          }
          if (related.length) {
            const additional = await Promise.all(
              related.map((receipt, index) =>
                (index % 2 ? worker : f.ledger).submitReconciliationReceipt(receipt),
              ),
            );
            expect(additional).toEqual(related.map(() => ({ status: "receipt_conflict" })));
          }
          if (pending)
            expect(await f.ledger.submitReconciliationReceipt(pending)).toEqual({
              status: "accepted",
            });
          expect(await f.ledger.putReconciliationBudget("USD", "200")).toMatchObject({
            used_atoms: "0",
          });
          expect(
            await f.ledger.putReconciliationPolicy({
              channel_id: f.channelA.id,
              supplier_currency: "USD",
              enabled: true,
              include_historical: true,
              age_seconds: 120,
              max_customer_atoms: "100",
              limit_atoms: "200",
            }),
          ).toMatchObject({ used_atoms: "0" });
          const ids = [
            first,
            disputed,
            eligible,
            ...related,
            ...(another ? [another] : []),
            ...(pending ? [pending] : []),
          ].map(({ request_id }) => request_id);
          await db`UPDATE public.billing_holds SET reconciliation_started_at=now()-interval '10 minutes' WHERE request_id=ANY(${ids}::uuid[])`;
          if (initialRunner && replacementRunner) {
            expect(await replacementRunner.runOnce(false)).toMatchObject({ is_leader: false });
            await initialRunner.stop();
            for (let i = 0; i < 2; i++) {
              expect(await replacementRunner.runOnce(false)).toMatchObject({ is_leader: true });
              expect(replacementRunner.metrics()).toContain(
                "stg_worker_reconciliation_receipts_processed_total 1\n",
              );
              expect(replacementRunner.metrics()).toContain(
                "stg_worker_reconciliation_waivers_total 1\n",
              );
            }
          } else {
            const run = await Promise.all([
              worker.processReconciliation(10),
              f.ledger.processReconciliation(10),
            ]);
            expect(run.map(({ waivers }) => waivers).sort()).toEqual([0, 1]);
            expect(run.map(({ receipts }) => receipts)).toEqual([0, 0]);
          }
          const receipts = await db<{ request_id: string; state: string }[]>`
          SELECT request_id, state FROM public.billing_reconciliation_receipts WHERE request_id=ANY(${ids}::uuid[])`;
          expect(receipts.find((row) => row.request_id === disputed.request_id)).toMatchObject({
            state: "REVIEW",
          });
          for (const receipt of related) {
            expect(receipts.find((row) => row.request_id === receipt.request_id)).toMatchObject({
              state: "REVIEW",
            });
          }
          expect(receipts.find((row) => row.request_id === first.request_id)).toMatchObject({
            state: applyFirst ? "APPLIED" : "REVIEW",
          });
          if (another)
            expect(receipts.find((row) => row.request_id === another.request_id)).toMatchObject({
              state: "REVIEW",
            });
          if (pending)
            expect(receipts.find((row) => row.request_id === pending.request_id)).toMatchObject({
              state: "APPLIED",
            });
          const waivers = await db<
            { request_id: string }[]
          >`SELECT request_id FROM public.billing_reconciliation_waivers`;
          expect(waivers.map(({ request_id }) => request_id)).toEqual([eligible.request_id]);
          const [risk] =
            await db`SELECT used_atoms::text FROM public.billing_reconciliation_budgets WHERE currency='USD'`;
          expect(risk.used_atoms).toBe("40");

          const release = {
            request_id: disputed.request_id,
            action: "RELEASE" as const,
            actor: "reviewer",
            reason: "separate verified evidence",
          };
          const attemptRelease = {
            ...release,
            attempt_id: disputed.attempt_id,
            evidence_ref: "reviewed-provider-record",
          };
          expect(await worker.resolveSupplierAttempt(attemptRelease)).toEqual({
            ok: false,
            code: "supplier_attempt_conflict",
          });
          for (const resolution of await Promise.allSettled([
            f.ledger.resolveRequest(release),
            worker.resolveRequest(release),
          ])) {
            expect(resolution).toMatchObject({
              status: "rejected",
              reason: { message: "Request already has a reconciliation receipt" },
            });
          }
          const decision = {
            attempt_id: disputed.attempt_id,
            actor: "reviewer",
            reason: "receipt linked to a different request",
            review_evidence_ref: "case-record",
          };
          expect(
            await worker.reviewReconciliationReceipt({ ...decision, action: "RESUME" }),
          ).toBeNull();
          expect(
            await f.ledger.reviewReconciliationReceipt({ ...decision, action: "DISMISS" }),
          ).toMatchObject({ state: "DISMISSED" });
          const resolutions = await Promise.all([
            f.ledger.resolveRequest(release),
            worker.resolveRequest(release),
          ]);
          expect(resolutions.map(({ replayed }) => replayed).sort()).toEqual([false, true]);
          expect(resolutions.map(({ state }) => state)).toEqual(["RELEASED", "RELEASED"]);
          for (const receipt of related) {
            const releaseRelated = { ...release, request_id: receipt.request_id };
            await expect(worker.resolveRequest(releaseRelated)).rejects.toThrow(
              "Request already has a reconciliation receipt",
            );
            expect(
              await worker.reviewReconciliationReceipt({
                ...decision,
                attempt_id: receipt.attempt_id,
                action: "DISMISS",
                review_evidence_ref: "review-" + receipt.attempt_id,
              }),
            ).toMatchObject({ state: "DISMISSED" });
            expect(await worker.resolveRequest(releaseRelated)).toMatchObject({
              state: "RELEASED",
              replayed: false,
            });
          }
          const charged =
            await db`SELECT request_id, customer_atoms::text, supplier_cost_atoms::text FROM public.billing_charges`;
          expect([...charged]).toEqual(
            applyFirst
              ? [{ request_id: first.request_id, customer_atoms: "25", supplier_cost_atoms: "19" }]
              : pending
                ? [
                    {
                      request_id: pending.request_id,
                      customer_atoms: "25",
                      supplier_cost_atoms: "31",
                    },
                  ]
                : [],
          );
          expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
        } finally {
          await replacementRunner?.stop();
          await initialRunner?.stop();
          await worker.drain();
        }
      },
      applyFirst ? (db) => migrateGatewayThrough(db, 2026120401) : undefined,
    ),
);

test.each([
  { defect: "null-only", verdict: "FINAL" as const, withUsage: true },
  { defect: "null-sibling", verdict: "FINAL" as const, withUsage: true },
  { defect: "null-sibling", verdict: "FINAL" as const, withUsage: false },
  { defect: "null-sibling", verdict: "NOT_EXECUTED" as const, withUsage: false },
  { defect: "missing-account", verdict: "FINAL" as const, withUsage: true },
  { defect: "short-wallet-allocation", verdict: "NOT_EXECUTED" as const, withUsage: false },
] as const)(
  "symptom: a $defect hold with a $verdict receipt stalls worker reconciliation before healthy receipts",
  ({ defect, verdict, withUsage }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const runner = createWorkerRunner({ db });
      try {
        await f.ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          kind: "CASH",
          external_ref: `receipt-stall-${defect}-${verdict}`,
          amount_atoms: "1000",
        });
        const openUnknown = async (providerRequest: string, evidenceRef: string) => {
          const request_id = crypto.randomUUID();
          const attempt_id = crypto.randomUUID();
          expect(
            await f.ledger.acquireHold({
              request_id,
              attempt_id,
              billing_account_id: f.billingAccount.id,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: request_id,
              customer_atoms: "100",
              supplier_account_id: f.accountA.id,
              supplier_channel_id: f.channelA.id,
              supplier_currency: "USD",
              supplier_atoms: "40",
              customer_price_version_id: f.flatBillingPrice.id,
              supplier_cost_version_id: f.costPrice.id,
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            }),
          ).toMatchObject({ ok: true });
          expect(
            await f.ledger.markUnknown(request_id, new Map([[attempt_id, providerRequest]])),
          ).toBe(true);
          const base = {
            request_id,
            attempt_id,
            provider_request_id: providerRequest,
            evidence_ref: evidenceRef,
            account_id: f.accountA.id,
            channel_id: f.channelA.id,
            currency: "USD",
            actor: "test-finance",
          };
          return verdict === "FINAL"
            ? {
                ...base,
                verdict: "FINAL" as const,
                supplier_cost_atoms: "19",
                ...(withUsage
                  ? { customer_usage: { input_tokens: "15", output_tokens: "10" } }
                  : {}),
              }
            : { ...base, verdict: "NOT_EXECUTED" as const };
        };

        const malformed = await openUnknown("prov-malformed", "ev-malformed");
        const healthy = await openUnknown("prov-healthy", "ev-healthy");
        expect(await f.ledger.submitReconciliationReceipt(malformed)).toEqual({
          status: "accepted",
        });
        expect(await f.ledger.submitReconciliationReceipt(healthy)).toEqual({
          status: "accepted",
        });
        await db`UPDATE public.billing_reconciliation_receipts SET created_at = now() - interval '2 minutes'
          WHERE attempt_id = ${malformed.attempt_id}::uuid`;
        await db`UPDATE public.billing_reconciliation_receipts SET created_at = now() - interval '1 minute'
          WHERE attempt_id = ${healthy.attempt_id}::uuid`;

        const [snapshot] = await db<{ supplier_holds: string; lot_allocations: string }[]>`
          SELECT supplier_holds::text, lot_allocations::text
          FROM public.billing_holds WHERE request_id = ${malformed.request_id}::uuid`;
        if (!snapshot) throw new Error("Expected the original hold snapshot");

        if (defect === "null-only") {
          await db`UPDATE public.billing_holds SET supplier_holds = '[null]'::jsonb
            WHERE request_id = ${malformed.request_id}::uuid`;
        } else if (defect === "null-sibling") {
          await db`UPDATE public.billing_holds SET supplier_holds = '[null]'::jsonb || supplier_holds
            WHERE request_id = ${malformed.request_id}::uuid`;
        } else if (defect === "missing-account") {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,account_id}', 'null'::jsonb)
            WHERE request_id = ${malformed.request_id}::uuid`;
        } else {
          await db`UPDATE public.billing_holds
            SET lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', '"99"'::jsonb)
            WHERE request_id = ${malformed.request_id}::uuid`;
        }

        if (defect === "null-only" || defect === "missing-account") {
          expect(await f.ledger.submitReconciliationReceipt(malformed)).toEqual({
            status: "identity_conflict",
          });
        }

        expect(await runner.runOnce(false)).toMatchObject({ is_leader: true });
        expect(runner.metrics()).toContain(
          "stg_worker_reconciliation_receipts_processed_total 2\n",
        );
        expect(await runner.runOnce(false)).toMatchObject({ is_leader: true });
        expect(runner.metrics()).toContain(
          "stg_worker_reconciliation_receipts_processed_total 2\n",
        );

        const receipts = await db<{ attempt_id: string; state: string; result: string | null }[]>`
          SELECT attempt_id, state, result FROM public.billing_reconciliation_receipts
          WHERE attempt_id IN (${malformed.attempt_id}::uuid, ${healthy.attempt_id}::uuid)`;
        const expectedResult =
          defect === "null-only" || defect === "missing-account"
            ? "identity_conflict"
            : defect === "null-sibling"
              ? "supplier_attempt_conflict"
              : "accounting_constraint";
        expect(receipts.find((row) => row.attempt_id === malformed.attempt_id)).toMatchObject({
          state: "REVIEW",
          result: expectedResult,
        });
        expect(receipts.find((row) => row.attempt_id === healthy.attempt_id)).toMatchObject({
          state: "APPLIED",
        });

        const [untouched] = await db<{ state: string; supplier_holds: string }[]>`
          SELECT state, supplier_holds::text FROM public.billing_holds
          WHERE request_id = ${malformed.request_id}::uuid`;
        expect(untouched?.state).toBe("UNKNOWN");
        if (defect === "short-wallet-allocation") {
          expect(untouched?.supplier_holds).toBe(snapshot.supplier_holds);
        } else {
          expect(untouched?.supplier_holds).not.toBe(snapshot.supplier_holds);
        }

        await db`UPDATE public.billing_holds
          SET supplier_holds = ${snapshot.supplier_holds}::text::jsonb,
            lot_allocations = ${snapshot.lot_allocations}::text::jsonb
          WHERE request_id = ${malformed.request_id}::uuid`;
        expect(
          await f.ledger.reviewReconciliationReceipt({
            attempt_id: malformed.attempt_id,
            action: "RESUME",
            review_evidence_ref: "repair-record",
            reason: "repaired persisted hold metadata",
            actor: "reviewer",
          }),
        ).toMatchObject({ state: "PENDING" });
        expect(await runner.runOnce(false)).toMatchObject({ is_leader: true });
        expect(runner.metrics()).toContain(
          "stg_worker_reconciliation_receipts_processed_total 3\n",
        );
        const [repairedReceipt] = await db<{ state: string }[]>`
          SELECT state FROM public.billing_reconciliation_receipts
          WHERE attempt_id = ${malformed.attempt_id}::uuid`;
        expect(repairedReceipt).toEqual({ state: "APPLIED" });
        if (verdict === "FINAL" && !withUsage) {
          expect(await f.ledger.releaseHold(malformed.request_id)).toBe(true);
          expect(await f.ledger.releaseHold(healthy.request_id)).toBe(true);
        }
        expect(await f.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      } finally {
        await runner.stop();
      }
    }),
);

test.each(["short-lot", "bad-channel", "bad-attempt-id", "bad-held-atoms"] as const)(
  "symptom: a malformed older unknown hold (%s) stalls reconciliation waivers for younger healthy holds",
  (defect) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const runner = createWorkerRunner({ db });
      try {
        await f.ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          kind: "CASH",
          external_ref: `waiver-stall-${defect}`,
          amount_atoms: "1000",
        });
        await f.ledger.putReconciliationBudget("USD", "200");
        await f.ledger.putReconciliationPolicy({
          billing_account_id: f.billingAccount.id,
          channel_id: f.channelA.id,
          supplier_currency: "USD",
          enabled: true,
          include_historical: true,
          age_seconds: 60,
          max_customer_atoms: "100",
          limit_atoms: "200",
        });

        const holdUnknown = async () => {
          const requestId = crypto.randomUUID();
          const attemptId = crypto.randomUUID();
          expect(
            await f.ledger.acquireHold({
              request_id: requestId,
              attempt_id: attemptId,
              billing_account_id: f.billingAccount.id,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: requestId,
              customer_atoms: "50",
              supplier_channel_id: f.channelA.id,
              supplier_account_id: f.accountA.id,
              supplier_currency: "USD",
              supplier_atoms: "20",
              customer_price_version_id: f.flatBillingPrice.id,
              supplier_cost_version_id: f.costPrice.id,
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            }),
          ).toMatchObject({ ok: true });
          expect(await f.ledger.markUnknown(requestId)).toBe(true);
          return { requestId, attemptId };
        };

        const broken = await holdUnknown();
        const healthy = await holdUnknown();
        await db`UPDATE public.billing_holds
          SET created_at = now() - interval '10 minutes', reconciliation_started_at = now() - interval '10 minutes'
          WHERE request_id = ${broken.requestId}::uuid`;
        await db`UPDATE public.billing_holds
          SET created_at = now() - interval '5 minutes', reconciliation_started_at = now() - interval '5 minutes'
          WHERE request_id = ${healthy.requestId}::uuid`;

        const [snapshot] = await db<{ supplier_holds: string; lot_allocations: string }[]>`
          SELECT supplier_holds::text, lot_allocations::text
          FROM public.billing_holds WHERE request_id = ${broken.requestId}::uuid`;
        if (!snapshot) throw new Error("Expected waiver hold snapshot");

        if (defect === "short-lot") {
          await db`UPDATE public.billing_holds
            SET lot_allocations = jsonb_set(lot_allocations, '{0,amount_atoms}', '"49"'::jsonb)
            WHERE request_id = ${broken.requestId}::uuid`;
        } else if (defect === "bad-channel") {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,channel_id}', '"not-a-uuid"'::jsonb)
            WHERE request_id = ${broken.requestId}::uuid`;
        } else if (defect === "bad-attempt-id") {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,attempt_id}', '"not-a-uuid"'::jsonb)
            WHERE request_id = ${broken.requestId}::uuid`;
        } else {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,held_atoms}', '"not-a-number"'::jsonb)
            WHERE request_id = ${broken.requestId}::uuid`;
        }

        expect(await runner.runOnce(false)).toMatchObject({ is_leader: true });
        expect(runner.metrics()).toContain("stg_worker_reconciliation_waivers_total 1\n");

        const states = await db<{ request_id: string; state: string }[]>`
          SELECT request_id, state FROM public.billing_holds
          WHERE request_id IN (${broken.requestId}::uuid, ${healthy.requestId}::uuid)`;
        expect(states.find((row) => row.request_id === broken.requestId)?.state).toBe("UNKNOWN");
        expect(states.find((row) => row.request_id === healthy.requestId)?.state).toBe("RELEASED");
        const [budgetAfterFirst] = await db<{ used_atoms: string }[]>`
          SELECT used_atoms::text FROM public.billing_reconciliation_budgets WHERE currency = 'USD'`;
        expect(budgetAfterFirst).toEqual({ used_atoms: "20" });

        await db`UPDATE public.billing_holds
          SET supplier_holds = ${snapshot.supplier_holds}::text::jsonb,
            lot_allocations = ${snapshot.lot_allocations}::text::jsonb
          WHERE request_id = ${broken.requestId}::uuid`;
        expect(await runner.runOnce(false)).toMatchObject({ is_leader: true });
        expect(runner.metrics()).toContain("stg_worker_reconciliation_waivers_total 2\n");
        const [repaired] = await db<{ state: string }[]>`
          SELECT state FROM public.billing_holds WHERE request_id = ${broken.requestId}::uuid`;
        expect(repaired?.state).toBe("RELEASED");
        const [budgetAfterRepair] = await db<{ used_atoms: string }[]>`
          SELECT used_atoms::text FROM public.billing_reconciliation_budgets WHERE currency = 'USD'`;
        expect(budgetAfterRepair).toEqual({ used_atoms: "40" });
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        await runner.stop();
      }
    }),
);

test.each(["null-supplier-snapshot", "malformed-price-adjustment"] as const)(
  "symptom: FINAL+usage receipt with %s throws out of Worker reconciliation and stalls healthy receipts",
  (defect) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const runner = createWorkerRunner({ db });
      try {
        await f.ledger.creditWallet({
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          kind: "CASH",
          external_ref: `receipt-metadata-${defect}`,
          amount_atoms: "1000",
        });
        const holdUnknown = async (tag: string) => {
          const request_id = crypto.randomUUID();
          const attempt_id = crypto.randomUUID();
          expect(
            await f.ledger.acquireHold({
              request_id,
              attempt_id,
              billing_account_id: f.billingAccount.id,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: request_id,
              customer_atoms: "100",
              supplier_channel_id: f.channelA.id,
              supplier_account_id: f.accountA.id,
              supplier_currency: "USD",
              supplier_atoms: "40",
              customer_price_version_id: f.flatBillingPrice.id,
              supplier_cost_version_id: f.costPrice.id,
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            }),
          ).toMatchObject({ ok: true });
          expect(
            await f.ledger.markUnknown(request_id, new Map([[attempt_id, `prov-${tag}`]])),
          ).toBe(true);
          return {
            request_id,
            attempt_id,
            account_id: f.accountA.id,
            channel_id: f.channelA.id,
            currency: "USD",
            provider_request_id: `prov-${tag}`,
            evidence_ref: `ev-${tag}`,
            actor: "finance",
            verdict: "FINAL" as const,
            supplier_cost_atoms: "12",
            customer_usage: { input_tokens: "10", output_tokens: "5" },
          };
        };

        const malformed = await holdUnknown("malformed");
        const healthy = await holdUnknown("healthy");
        expect(await f.ledger.submitReconciliationReceipt(malformed)).toEqual({
          status: "accepted",
        });
        expect(await f.ledger.submitReconciliationReceipt(healthy)).toEqual({ status: "accepted" });
        await db`UPDATE public.billing_reconciliation_receipts SET created_at = now() - interval '2 minutes'
          WHERE attempt_id = ${malformed.attempt_id}::uuid`;
        await db`UPDATE public.billing_reconciliation_receipts SET created_at = now() - interval '1 minute'
          WHERE attempt_id = ${healthy.attempt_id}::uuid`;

        const [snapshot] = await db<{ supplier_holds: string }[]>`
          SELECT supplier_holds::text FROM public.billing_holds WHERE request_id = ${malformed.request_id}::uuid`;
        if (!snapshot) throw new Error("Expected snapshot");
        if (defect === "null-supplier-snapshot") {
          const eurCostPrice = await f.catalog.createPriceVersion({
            side: "SUPPLIER",
            currency: "EUR",
            basis: "PROVIDER_USAGE",
            rates: {
              input_tokens: { numerator: "1", denominator: "2" },
              output_tokens: { numerator: "1", denominator: "2" },
            },
          });
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(
              jsonb_set(supplier_holds, '{0,cost_version_id}', to_jsonb(${eurCostPrice.id}::text)),
              '{0,supplier_pricing_snapshot}', 'null'::jsonb)
            WHERE request_id = ${malformed.request_id}::uuid`;
        } else {
          await db`UPDATE public.billing_holds
            SET supplier_holds = jsonb_set(supplier_holds, '{0,customer_price_adjustment,override_id}', '"not-a-uuid"'::jsonb)
            WHERE request_id = ${malformed.request_id}::uuid`;
        }

        expect(await runner.runOnce(false)).toMatchObject({ is_leader: true });
        expect(runner.metrics()).toContain(
          "stg_worker_reconciliation_receipts_processed_total 2\n",
        );
        const receipts = await db<{ attempt_id: string; state: string; result: string | null }[]>`
          SELECT attempt_id, state, result FROM public.billing_reconciliation_receipts
          WHERE attempt_id IN (${malformed.attempt_id}::uuid, ${healthy.attempt_id}::uuid)`;
        expect(receipts.find((row) => row.attempt_id === malformed.attempt_id)).toEqual({
          attempt_id: malformed.attempt_id,
          state: "REVIEW",
          result:
            defect === "null-supplier-snapshot"
              ? "historical_price_unavailable"
              : "customer_authorization_unavailable",
        });
        expect(receipts.find((row) => row.attempt_id === healthy.attempt_id)?.state).toBe(
          "APPLIED",
        );

        await db`UPDATE public.billing_holds SET supplier_holds = ${snapshot.supplier_holds}::text::jsonb
          WHERE request_id = ${malformed.request_id}::uuid`;
        expect(
          await f.ledger.reviewReconciliationReceipt({
            attempt_id: malformed.attempt_id,
            action: "RESUME",
            review_evidence_ref: "repair-metadata",
            reason: "repaired attempt metadata",
            actor: "reviewer",
          }),
        ).toMatchObject({ state: "PENDING" });
        expect(await runner.runOnce(false)).toMatchObject({ is_leader: true });
        expect(runner.metrics()).toContain(
          "stg_worker_reconciliation_receipts_processed_total 3\n",
        );
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        await runner.stop();
      }
    }),
);

test("symptom: customer-only releaseHold crashes with TypeError when supplier_holds contains a null attempt", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      kind: "CASH",
      external_ref: "customer-release-null-attempt",
      amount_atoms: "100",
    });
    const requestId = crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    expect(
      await f.ledger.acquireHold({
        request_id: requestId,
        attempt_id: attemptId,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: requestId,
        customer_atoms: "50",
        supplier_channel_id: f.channelA.id,
        supplier_account_id: f.accountA.id,
        supplier_currency: "USD",
        supplier_atoms: "20",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).toMatchObject({ ok: true });
    await db`UPDATE public.billing_holds SET supplier_holds = '[null]'::jsonb || supplier_holds
      WHERE request_id = ${requestId}::uuid`;
    expect(await f.ledger.releaseHold(requestId, "CUSTOMER")).toBe(true);
    const [row] = await db<{ state: string; reconciliation_started_at: Date | null }[]>`
      SELECT state, reconciliation_started_at FROM public.billing_holds
      WHERE request_id = ${requestId}::uuid`;
    expect(row?.state).toBe("RELEASED");
    expect(row?.reconciliation_started_at).not.toBeNull();
  }));
