import { expect, test } from "bun:test";
import { encodeSSE } from "@gateway/ai";
import { waitFor } from "./adversarial-billing-fixture.ts";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";
import { db, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

function chatPost(key: string, model: string, idempotencyKey: string, signal?: AbortSignal) {
  return {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({
      model,
      stream: true,
      max_tokens: 24,
      messages: [{ role: "user", content: "Return a short answer." }],
    }),
    ...(signal ? { signal } : {}),
  };
}

test("an interrupted terminal with usage but no business output requires review", async () => {
  await withBuiltinProviderFixture(
    async ({ runtime, key, addModel }) => {
      await addModel("cancel-billing-input-only", [
        {
          provider: "openai",
          upstreamModel: "confirmed-input-only",
          scenario: {},
          respond: () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    encodeSSE({
                      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                    }),
                  );
                  controller.enqueue(
                    encodeSSE({
                      choices: [],
                      usage: { prompt_tokens: 7, completion_tokens: 0 },
                    }),
                  );
                  controller.close();
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            ),
        },
      ]);
      const response = await runtime.fetchPublic(
        new Request(
          "http://gateway.test/v1/chat/completions",
          chatPost(key, "cancel-billing-input-only", crypto.randomUUID()),
        ),
      );
      const requestId = response.headers.get("x-request-id")!;
      await response.text();
      expect(response.status).toBe(200);
      const bill = await runtime.queries.getRequestBilling(requestId);
      expect(bill).toMatchObject({
        hold: { state: "UNKNOWN", deliveryReview: { reason: "NO_OUTPUT" } },
        charge: null,
      });
      expect(BigInt(bill.hold!.heldAtoms)).toBeGreaterThan(14n);
      const [wallet] =
        await db`SELECT available_atoms::text, reserved_atoms::text, spent_atoms::text
        FROM public.wallets WHERE id = ${bill.hold!.walletId}`;
      expect(wallet).toEqual({
        available_atoms: String(10000000n - BigInt(bill.hold!.heldAtoms)),
        reserved_atoms: bill.hold!.heldAtoms,
        spent_atoms: "0",
      });
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 1,
      });
      await runtime.ledger.resolveRequest({
        request_id: requestId,
        action: "RELEASE",
        actor: "finance",
        reason: "No delivered content",
      });
    },
    { streamEstimatedSettlement: false },
  );
});

test.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
] as const)(
  "disconnect before headers cannot autocharge with estimation=%s, manual release=%s",
  async (streamEstimatedSettlement, release) => {
    await withBuiltinProviderFixture(
      async ({ runtime, key, addModel, requests }) => {
        const model = "cancel-billing-" + crypto.randomUUID();
        const releaseMock = Promise.withResolvers<void>();
        const idempotencyKey = crypto.randomUUID();
        const controller = new AbortController();
        await addModel(model, [
          {
            provider: "openai",
            upstreamModel: "before-first-upstream-packet",
            scenario: {},
            respond: async () => {
              await releaseMock.promise;
              return new Response(null, { status: 502 });
            },
          },
        ]);
        const listener = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: (req, server) =>
            runtime.fetchPublic(req, { getPeerAddress: () => server.requestIP(req)?.address }),
        });
        try {
          const url = new URL("/v1/chat/completions", listener.url);
          const result = fetch(url, chatPost(key, model, idempotencyKey, controller.signal)).then(
            (response) => response.status,
            (error: Error) => error.name,
          );
          await waitFor(async () => requests.length === 1);
          controller.abort();
          expect(await result).toBe("AbortError");
          await waitFor(async () => runtime.lifecycle.size === 0);
          const replays = await Promise.all(
            Array.from({ length: 4 }, () => fetch(url, chatPost(key, model, idempotencyKey))),
          );
          expect(replays.map((r) => r.status)).toEqual([409, 409, 409, 409]);
          expect(new Set(replays.map((r) => r.headers.get("x-request-id"))).size).toBe(1);
          const replay = replays[0]!;
          expect(replay.status).toBe(409);
          expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
          const id = replay.headers.get("x-request-id")!;
          expect(id).toBeTruthy();
          const bill = await runtime.queries.getRequestBilling(id);
          expect(bill).toMatchObject({ hold: { state: "UNKNOWN" }, charge: null });
          expect(bill.hold!.supplierHolds).toHaveLength(1);
          const attempt = bill.hold!.supplierHolds[0]!;
          expect(attempt.state).toBe("UNKNOWN");
          const receipt = {
            request_id: id,
            attempt_id: attempt.attempt_id,
            account_id: attempt.account_id,
            channel_id: attempt.channel_id,
            currency: attempt.currency,
            provider_request_id: "fixture-" + id,
            match_reason: "Fixture tracked the only upstream dispatch",
            actor: "fixture",
            evidence_ref: "cancel-before-headers-" + id,
            verdict: "FINAL" as const,
            supplier_cost_atoms: "8",
            customer_usage: { input_tokens: "4", cached_input_tokens: "0", output_tokens: "0" },
          };
          expect(await runtime.ledger.submitReconciliationReceipt(receipt)).toMatchObject({
            status: "accepted",
          });
          await Promise.all([
            runtime.ledger.processReconciliation(1),
            runtime.ledger.processReconciliation(1),
          ]);
          const [receiptResult] = await db`SELECT result FROM public.billing_reconciliation_receipts
        WHERE request_id = ${id}`;
          expect(
            await runtime.ledger.submitReconciliationReceipt(receipt),
            JSON.stringify({
              receiptResult,
              walletLeaseId: bill.hold?.walletLeaseId,
              supplierLeaseId: bill.hold?.supplierLeaseId,
              attempt,
            }),
          ).toMatchObject({
            status: "replayed",
            state: "APPLIED",
          });
          expect(
            await runtime.ledger.submitReconciliationReceipt({
              ...receipt,
              customer_usage: { input_tokens: "5", cached_input_tokens: "0", output_tokens: "0" },
            }),
          ).toMatchObject({ status: "receipt_conflict" });
          const review = await runtime.ledger.queryReconciliationCases({
            filter: "review",
            request_id: id,
          });
          expect(review.data).toHaveLength(1);
          expect(review.data[0]).toMatchObject({
            request_id: id,
            state: "UNKNOWN",
            delivery_review: { reason: "NO_OUTPUT" },
            supplier_holds: [{ state: "SETTLED" }],
          });
          expect((await runtime.queries.getRequestBilling(id)).charge).toBeNull();
          const resolve = () =>
            runtime.ledger.resolveRequest({
              request_id: id,
              actor: "finance",
              reason: "Checked delivery evidence",
              ...(release
                ? { action: "RELEASE" as const }
                : {
                    action: "SETTLE" as const,
                    billing_price_id: attempt.customer_price_version_id!,
                    usage: receipt.customer_usage,
                    supplier_cost_atoms: "8",
                  }),
            });
          if (!release) {
            await expect(
              runtime.ledger.resolveRequest({
                request_id: id,
                actor: "finance",
                reason: "Different from the recorded final usage",
                action: "SETTLE",
                billing_price_id: attempt.customer_price_version_id!,
                usage: { ...receipt.customer_usage, input_tokens: "5" },
                supplier_cost_atoms: "8",
              }),
            ).rejects.toMatchObject({ code: "reconcile_required_conflict" });
            expect((await runtime.queries.getRequestBilling(id)).charge).toBeNull();
            await expect(
              runtime.ledger.resolveRequest({
                request_id: id,
                actor: "finance",
                reason: "Incorrect dimensions",
                action: "SETTLE",
                billing_price_id: attempt.customer_price_version_id!,
                usage: { input_tokens: "2", output_tokens: "99999999" },
                supplier_cost_atoms: "8",
              }),
            ).rejects.toMatchObject({ code: "reconcile_required_conflict" });
          }
          expect(review.data[0]!.delivery_review?.usage).toEqual(receipt.customer_usage);
          const decisions = await Promise.all([resolve(), resolve()]);
          expect(decisions.map((r) => r.replayed).sort()).toEqual([false, true]);
          expect(decisions.map((r) => r.state)).toEqual(
            release ? ["RELEASED", "RELEASED"] : ["UNKNOWN_RESOLVED", "UNKNOWN_RESOLVED"],
          );
          const final = await runtime.queries.getRequestBilling(id);
          expect(final).toMatchObject(
            release
              ? { hold: { state: "RELEASED", supplierHolds: [{ state: "SETTLED" }] }, charge: null }
              : {
                  hold: { state: "SETTLED" },
                  charge: {
                    outcome: "UNKNOWN_RESOLVED",
                    customerAtoms: "8",
                    supplierCostAtoms: "8",
                  },
                },
          );
          const [charge] =
            await db`SELECT count(*)::int AS count FROM public.billing_charges WHERE request_id = ${id}`;
          expect(charge?.count).toBe(release ? 0 : 1);
          expect(
            (await runtime.ledger.queryReconciliationCases({ filter: "review", request_id: id }))
              .data,
          ).toHaveLength(0);
          const [wallet] =
            await db`SELECT available_atoms::text, reserved_atoms::text, spent_atoms::text FROM public.wallets WHERE id = ${bill.hold!.walletId}`;
          expect(wallet).toEqual({
            available_atoms: release ? "10000000" : "9999992",
            reserved_atoms: "0",
            spent_atoms: release ? "0" : "8",
          });
          const [cost] =
            await db`SELECT SUM(atoms)::text AS spent FROM public.ledger_entries WHERE request_id=${id} AND side='SUPPLIER' AND account='upstream:expense'`;
          expect(cost?.spent).toBe("8");
          expect(requests.map(({ body }) => body.model)).toEqual(["before-first-upstream-packet"]);
          expect(await runtime.ledger.auditConservation()).toMatchObject({
            ok: true,
            open_holds: 0,
            unknown_holds: 0,
          });
        } finally {
          controller.abort();
          releaseMock.resolve();
          await listener.stop(true);
        }
      },
      { streamEstimatedSettlement },
    );
  },
);
