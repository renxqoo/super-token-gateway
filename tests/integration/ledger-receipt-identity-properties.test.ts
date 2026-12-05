import { expect, test } from "bun:test";
import { createLedgerEngine, migrate } from "@gateway/ledger";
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
        let worker = createLedgerEngine(db, { enableLeases: false });
        try {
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
            await worker.drain();
            worker = createLedgerEngine(db, { enableLeases: false });
          }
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
          const ids = [first, disputed, eligible, ...related, ...(another ? [another] : [])].map(
            ({ request_id }) => request_id,
          );
          await db`UPDATE public.billing_holds SET reconciliation_started_at=now()-interval '10 minutes' WHERE request_id=ANY(${ids}::uuid[])`;
          const run = await Promise.all([
            worker.processReconciliation(10),
            f.ledger.processReconciliation(10),
          ]);
          expect(run.map(({ waivers }) => waivers).sort()).toEqual([0, 1]);
          expect(run.map(({ receipts }) => receipts)).toEqual([0, 0]);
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
              : [],
          );
          expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
        } finally {
          await worker.drain();
        }
      },
      applyFirst ? (db) => migrateGatewayThrough(db, 2026120401) : undefined,
    ),
);
