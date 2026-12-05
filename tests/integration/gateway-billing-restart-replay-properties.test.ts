import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

test.each([1, 2])(
  "symptom: an idempotent request redispatches after a Gateway restart following %i supplier switches",
  async (switches) => {
    const fails = Array.from({ length: switches }, (_, i) =>
      fakeUpstream("rejected-" + i, { status: 503 }),
    );
    const served = fakeUpstream("final");
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const config = makeConfig();
    const first = createGatewayRuntime({ config, db, wasmExecutor: null });
    let resumed: ReturnType<typeof createGatewayRuntime> | undefined;
    let sent: Promise<Response> | undefined;
    let closed = false;
    served.set({
      async respond() {
        entered.resolve();
        await gate.promise;
        return Response.json({
          id: "replay-final",
          object: "chat.completion",
          choices: [
            { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
    });
    try {
      await first.start();
      const f = await setup(first, [...fails, served], {
        strategy: "WEIGHTED",
        priority: [...fails.map((_, i) => 10 - i), 0],
        maxAttempts: switches + 1,
      });
      const idem = crypto.randomUUID();
      sent = Promise.resolve(f.chat(false, AbortSignal.timeout(5000), { key: idem }));
      await Promise.race([
        entered.promise,
        sent.then((r) => {
          throw new Error("Request ended before the funded backup was dispatched: " + r.status);
        }),
      ]);
      const duplicate = await f.chat(false, undefined, { key: idem });
      expect(duplicate.status).toBe(409);
      expect(await duplicate.text()).toContain("idempotency_in_progress");
      gate.resolve();
      const success = await sent;
      expect(success.status, await success.text()).toBe(200);
      const requestId = success.headers.get("x-request-id");
      expect(requestId).toBeTruthy();
      await first.close();
      closed = true;
      resumed = createGatewayRuntime({ config, db, wasmExecutor: null });
      await resumed.start();
      const replay = (content: string) =>
        resumed!.publicApp.fetch(
          new Request("http://gateway.local/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: "Bearer " + f.key,
              "idempotency-key": idem,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model: f.model,
              stream: false,
              max_tokens: 20,
              messages: [{ role: "user", content }],
            }),
          }),
        );
      for (const [content, code] of [
        ["hi", "idempotency_replayed"],
        ["changed", "idempotency_conflict"],
      ] as const) {
        const duplicate = await replay(content);
        expect(duplicate.status).toBe(409);
        if (code === "idempotency_replayed")
          expect(duplicate.headers.get("x-request-id")).toBe(requestId);
        expect(await duplicate.text()).toContain(code);
      }
      expect([...fails, served].map((u) => u.calls())).toEqual(
        Array.from({ length: switches + 1 }, () => 1),
      );
      const [hold] = await db`
        SELECT state, wallet_lease_id, supplier_lease_id, jsonb_array_length(supplier_holds) AS attempts
        FROM public.billing_holds WHERE request_id = ${requestId}
      `;
      expect(hold).toEqual({
        state: "SETTLED",
        wallet_lease_id: null,
        supplier_lease_id: null,
        attempts: switches + 1,
      });
      const charges = await db`
        SELECT customer_atoms::text,supplier_cost_atoms::text FROM public.billing_charges WHERE request_id = ${requestId}
      `;
      expect([...charges]).toEqual([{ customer_atoms: "15", supplier_cost_atoms: "15" }]);
      expect(await resumed.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      gate.resolve();
      await sent?.catch(() => undefined);
      if (!closed) await first.close();
      await resumed?.close();
      await Promise.all([...fails, served].map((u) => u.server.stop(true)));
    }
  },
);
