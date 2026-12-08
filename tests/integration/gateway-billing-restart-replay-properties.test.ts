import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createWorkerRunner } from "@gateway/worker";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

function serveGateway(runtime: ReturnType<typeof createGatewayRuntime>) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => runtime.fetchPublic(request),
  });
}

test.each([1, 2])(
  "property: Gateway restart during lease takeover preserves public replay after %i supplier switches",
  async (switches) => {
    const fails = Array.from({ length: switches }, (_, i) =>
      fakeUpstream("rejected-" + i, { status: 503 }),
    );
    const served = fakeUpstream("final");
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const config = makeConfig({ attemptTimeoutMs: 12_000 });
    const first = createGatewayRuntime({ config, db, wasmExecutor: null });
    const worker = createWorkerRunner({ db });
    let resumed: ReturnType<typeof createGatewayRuntime> | undefined;
    let previousServer: ReturnType<typeof Bun.serve> | undefined;
    let replacementServer: ReturnType<typeof Bun.serve> | undefined;
    let sent: Promise<Response> | undefined;
    let closing: Promise<void> | undefined;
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
      const expires = new Date(Date.now() + 60_000).toISOString();
      const channel = f.channels[0]!;
      const reserve = async () => {
        const requestId = crypto.randomUUID();
        const result = await first.ledger.acquireHold({
          request_id: requestId,
          attempt_id: crypto.randomUUID(),
          billing_account_id: f.billingAccountId,
          operation: "chat",
          model: f.model,
          currency: "USD",
          idempotency_key: null,
          fingerprint: requestId,
          customer_atoms: "100",
          supplier_account_id: String(channel.account_id),
          supplier_channel_id: String(channel.id),
          supplier_currency: "USD",
          supplier_atoms: "100",
          expires_at: expires,
        });
        expect(result).toMatchObject({ ok: true, replayed: false });
        return requestId;
      };
      const warm = await Promise.all(Array.from({ length: 16 }, () => reserve()));
      await Promise.all(warm.map((requestId) => first.ledger.releaseHold(requestId)));
      const leasedRequest = await reserve();
      const links = async () => {
        const [row] = await db<
          { state: string; wallet_lease_id: string | null; supplier_lease_id: string | null }[]
        >`
          SELECT state, wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id = ${leasedRequest}::uuid`;
        return row!;
      };
      const original = await links();
      expect(original.state).toBe("HELD");
      expect(typeof original?.wallet_lease_id).toBe("string");
      expect(typeof original?.supplier_lease_id).toBe("string");

      const idem = crypto.randomUUID();
      const submit = (server: ReturnType<typeof Bun.serve>, content = "hi") =>
        fetch(new URL("/v1/chat/completions", server.url), {
          method: "POST",
          signal: AbortSignal.timeout(15_000),
          headers: {
            authorization: `Bearer ${f.key}`,
            "idempotency-key": idem,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: f.model,
            stream: false,
            max_tokens: 20,
            messages: [{ role: "user", content }],
          }),
        });
      previousServer = serveGateway(first);
      sent = submit(previousServer);
      await Promise.race([
        entered.promise,
        sent.then((r) => {
          throw new Error("Request ended before the funded backup was dispatched: " + r.status);
        }),
      ]);
      const attemptCount =
        () => db`SELECT request_id, state, jsonb_array_length(supplier_holds) AS attempts,
        wallet_lease_id, supplier_lease_id FROM public.billing_holds
        WHERE billing_account_id = ${f.billingAccountId}::uuid AND idempotency_key = ${idem}`;
      const [pending] = await attemptCount();
      expect(pending).toMatchObject({
        state: "HELD",
        attempts: switches + 1,
        wallet_lease_id: null,
        supplier_lease_id: null,
      });
      const requestId = pending.request_id;
      closing = first.close(15_000);
      void closing.catch(() => undefined);
      resumed = createGatewayRuntime({ config, db, wasmExecutor: null });
      await resumed.start();
      replacementServer = serveGateway(resumed);
      await db.begin(async (tx) => {
        await tx`UPDATE public.billing_holds SET expires_at = clock_timestamp() - interval '1 second'
          WHERE request_id = ${leasedRequest}::uuid`;
        await tx`UPDATE public.wallet_leases SET expires_at = clock_timestamp() - interval '1 second'
          WHERE id = ${original.wallet_lease_id}::uuid`;
        await tx`UPDATE public.supplier_leases SET expires_at = clock_timestamp() - interval '1 second'
          WHERE id = ${original.supplier_lease_id}::uuid`;
      });
      expect(await worker.runOnce(false)).toMatchObject({
        is_leader: true,
        swept_holds: 1,
        swept_leases: 2,
      });
      expect(await links()).toEqual({
        state: "UNKNOWN",
        wallet_lease_id: null,
        supplier_lease_id: null,
      });
      const duplicate = await submit(replacementServer);
      expect(duplicate.status).toBe(409);
      expect(duplicate.headers.get("x-request-id")).toBe(requestId);
      expect(await duplicate.text()).toContain("idempotency_in_progress");
      expect(await attemptCount()).toEqual([pending]);
      expect(await f.charges()).toEqual({ n: 0, u: 0, atoms: "0" });
      expect(await resumed.ledger.releaseHold(leasedRequest)).toBe(true);

      await db`UPDATE public.billing_holds SET expires_at = clock_timestamp() - interval '1 second'
        WHERE request_id = ${requestId}::uuid`;
      expect(await worker.runOnce(false)).toMatchObject({ swept_holds: 1, swept_leases: 0 });
      const [recovered] = await attemptCount();
      expect(recovered).toEqual({ ...pending, state: "UNKNOWN" });
      const pendingReview = await submit(replacementServer);
      expect(pendingReview.status).toBe(409);
      expect(pendingReview.headers.get("x-request-id")).toBe(requestId);
      expect(await pendingReview.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
      expect(await f.charges()).toEqual({ n: 0, u: 0, atoms: "0" });
      gate.resolve();
      const success = await sent;
      expect(success.status, await success.text()).toBe(200);
      expect(success.headers.get("x-request-id")).toBe(requestId);
      await closing;
      for (const [content, code] of [
        ["hi", "idempotency_replayed"],
        ["changed", "idempotency_conflict"],
      ] as const) {
        const duplicate = await submit(replacementServer, content);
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
      const cleanup = await Promise.allSettled([
        closing ?? first.close(),
        resumed?.close(),
        worker.stop(),
        previousServer?.stop(true),
        replacementServer?.stop(true),
        ...[...fails, served].map((u) => u.server.stop(true)),
      ]);
      expect(cleanup.filter((result) => result.status === "rejected")).toEqual([]);
    }
  },
);
