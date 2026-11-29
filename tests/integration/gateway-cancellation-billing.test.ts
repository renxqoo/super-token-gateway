import { expect, test } from "bun:test";
import { encodeSSE } from "@gateway/protocol";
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

test("confirmed final zero upstream output releases the output reserve and charges only input", async () => {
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
        hold: { state: "SETTLED" },
        charge: { usage: { input_tokens: "7", output_tokens: "0" }, customerAtoms: "14" },
      });
      expect(BigInt(bill.hold!.heldAtoms)).toBeGreaterThan(14n);
      const [wallet] =
        await db`SELECT available_atoms::text, reserved_atoms::text, spent_atoms::text
        FROM public.wallets WHERE id = ${bill.hold!.walletId}`;
      expect(wallet).toEqual({
        available_atoms: "9999986",
        reserved_atoms: "0",
        spent_atoms: "14",
      });
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    },
    { streamEstimatedSettlement: false },
  );
});

test("disconnect before upstream headers retains unknown usage until a verified receipt settles input exactly once", async () => {
  await withBuiltinProviderFixture(
    async ({ runtime, key, addModel, requests }) => {
      const releaseMock = Promise.withResolvers<void>();
      const idempotencyKey = crypto.randomUUID();
      const controller = new AbortController();
      await addModel("cancel-billing", [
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
        const result = fetch(
          url,
          chatPost(key, "cancel-billing", idempotencyKey, controller.signal),
        ).then(
          (response) => response.status,
          (error: Error) => error.name,
        );
        await waitFor(async () => requests.length === 1);
        controller.abort();
        expect(await result).toBe("AbortError");
        await waitFor(async () => runtime.lifecycle.size === 0);
        const replay = await fetch(url, chatPost(key, "cancel-billing", idempotencyKey));
        expect(replay.status).toBe(409);
        expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
        const id = replay.headers.get("x-request-id")!;
        expect(id).toBeTruthy();
        const bill = await runtime.queries.getRequestBilling(id);
        expect(bill).toMatchObject({ hold: { state: "UNKNOWN" }, charge: null });
        const attempt = bill.hold!.supplierHolds[0]!;
        const receipt = {
          request_id: id,
          attempt_id: attempt.attempt_id,
          account_id: attempt.account_id,
          channel_id: attempt.channel_id,
          currency: attempt.currency,
          provider_request_id: "fixture-confirmed-single-attempt",
          match_reason: "Fixture tracked the only upstream dispatch",
          actor: "fixture",
          evidence_ref: "cancel-before-headers-final",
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
            attemptKeys: Object.keys(attempt),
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
        const final = await runtime.queries.getRequestBilling(id);
        expect(final).toMatchObject({
          hold: { state: "SETTLED" },
          charge: { outcome: "UNKNOWN_RESOLVED", customerAtoms: "8", supplierCostAtoms: "8" },
        });
        const [charge] =
          await db`SELECT count(*)::int AS count FROM public.billing_charges WHERE request_id = ${id}`;
        expect(charge?.count).toBe(1);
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
    { streamEstimatedSettlement: false },
  );
});

test("symptom: a streamed cancel before upstream headers keeps the customer wallet reserved", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    const allowResponse = Promise.withResolvers<void>();
    const controller = new AbortController();
    const idempotencyKey = crypto.randomUUID();
    const model = "cancel-before-headers-release-customer";
    await addModel(model, [
      {
        provider: "openai",
        upstreamModel: model,
        scenario: {},
        async respond() {
          await allowResponse.promise;
          return new Response(null, { status: 502 });
        },
      },
    ]);
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) =>
        runtime.fetchPublic(request, { getPeerAddress: () => server.requestIP(request)?.address }),
    });
    try {
      const url = new URL("/v1/chat/completions", listener.url);
      const pending = fetch(url, chatPost(key, model, idempotencyKey, controller.signal)).catch(
        (error: Error) => error.name,
      );
      await waitFor(async () => requests.length === 1);
      controller.abort();
      expect(await pending).toBe("AbortError");
      await waitFor(async () => runtime.lifecycle.size === 0);
      const responses = await Promise.all(
        Array.from({ length: 4 }, () => fetch(url, chatPost(key, model, idempotencyKey))),
      );
      expect(responses.map(({ status }) => status)).toEqual([409, 409, 409, 409]);
      const ids = new Set(responses.map(({ headers }) => headers.get("x-request-id")));
      expect(ids.size).toBe(1);
      const [id] = ids;
      expect(id).toBeTruthy();
      const bill = await runtime.queries.getRequestBilling(id!);
      expect(bill).toMatchObject({
        hold: { state: "RELEASED", supplierHolds: [{ state: "UNKNOWN" }] },
        charge: null,
      });
      const [wallet] = await db.unsafe(
        "SELECT available_atoms::text, reserved_atoms::text, spent_atoms::text FROM public.wallets WHERE id = $1",
        [bill.hold!.walletId],
      );
      expect(wallet).toEqual({
        available_atoms: "10000000",
        reserved_atoms: "0",
        spent_atoms: "0",
      });
      expect(requests).toHaveLength(1);

      expect(bill.hold?.reconciliationStartedAt).toBeTruthy();
      const attempt = bill.hold!.supplierHolds[0]!;
      const receipt = {
        request_id: id!,
        attempt_id: attempt.attempt_id,
        account_id: attempt.account_id,
        channel_id: attempt.channel_id,
        currency: attempt.currency,
        provider_request_id: "fixture-terminal-supplier-only",
        match_reason: "Fixture identified the only upstream dispatch",
        actor: "fixture",
        evidence_ref: "preheaders-cancel-supplier-billed",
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
      expect(await runtime.ledger.submitReconciliationReceipt(receipt)).toMatchObject({
        state: "APPLIED",
        status: "replayed",
      });
      expect(await runtime.queries.getRequestBilling(id!)).toMatchObject({
        hold: { state: "RELEASED", supplierHolds: [{ state: "SETTLED" }] },
        charge: null,
      });
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    } finally {
      allowResponse.resolve();
      controller.abort();
      await listener.stop(true);
    }
  });
});
