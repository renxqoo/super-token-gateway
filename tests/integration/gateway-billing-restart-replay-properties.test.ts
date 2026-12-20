import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createInferenceRequestLogWriter } from "@gateway/ledger";
import { createWorkerRunner } from "@gateway/worker";
import {
  db,
  fakeUpstream,
  internalCall,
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
        wallet_lease_id: original.wallet_lease_id,
        supplier_lease_id: original.supplier_lease_id,
      });
      const detachedPending = { ...pending, wallet_lease_id: null, supplier_lease_id: null };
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
      expect(await attemptCount()).toEqual([detachedPending]);
      expect(await f.charges()).toEqual({ n: 0, u: 0, atoms: "0" });
      expect(await resumed.ledger.releaseHold(leasedRequest)).toBe(true);

      await db`UPDATE public.billing_holds SET expires_at = clock_timestamp() - interval '1 second'
        WHERE request_id = ${requestId}::uuid`;
      expect(await worker.runOnce(false)).toMatchObject({ swept_holds: 1, swept_leases: 0 });
      const [recovered] = await attemptCount();
      expect(recovered).toEqual({ ...detachedPending, state: "UNKNOWN" });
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

test.each([1, 3])(
  "a lost commit acknowledgement charges or dispatches again on %i retries",
  async (retries) => {
    const provider = fakeUpstream("ack-loss");
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    const commit = runtime.ledger.commitTerminal;
    try {
      await runtime.start();
      const f = await setup(runtime, [provider], { maxAttempts: 1 });
      runtime.ledger.commitTerminal = async (input) => {
        const result = await commit(input);
        if (!result.ok) return result;
        throw new Error("lost commit result");
      };
      const key = crypto.randomUUID();
      const send = () => f.chat(false, undefined, { key });
      const first = await send();
      expect(first.status).toBe(503);
      expect(await first.json()).toMatchObject({ error: { code: "ledger_commit_failed" } });
      const request_id = first.headers.get("x-request-id")!;
      runtime.ledger.commitTerminal = commit;
      for (const replay of await Promise.all(Array.from({ length: retries }, send))) {
        expect(replay.status).toBe(409);
        expect(replay.headers.get("x-request-id")).toBe(request_id);
        expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
      }
      expect(provider.calls()).toBe(1);
      expect(await f.charges()).toEqual({ n: 1, u: 1, atoms: "15" });
      const pending = await runtime.ledger.queryReconciliationCases({
        request_id,
        filter: "review",
      });
      expect(pending.data).toHaveLength(1);
      expect(pending.data[0]).toMatchObject({
        request_id,
        state: "SETTLED",
        delivery_review: { reason: "UNCONFIRMED" },
      });
      expect((await f.audit()).ok).toBe(true);
    } finally {
      runtime.ledger.commitTerminal = commit;
      await runtime.close();
      await provider.server.stop(true);
    }
  },
);

test.each([false, true])(
  "abort during terminal logging leaves a false success after a debit (review writer unavailable=%s)",
  async (offline) => {
    const provider = fakeUpstream("terminal-disconnect");
    const writer = createInferenceRequestLogWriter(db);
    const client = new AbortController();
    const runtime = createGatewayRuntime({
      config: makeConfig(),
      db,
      requestLogWriter: {
        ...writer,
        async record(row, attempts) {
          await writer.record(row, attempts);
          if (row.status === 200 && row.operation === "chat") client.abort();
        },
      },
    });
    const mark = runtime.ledger.markUnknown;
    try {
      await runtime.start();
      const f = await setup(runtime, [provider], { maxAttempts: 1 });
      if (offline)
        runtime.ledger.markUnknown = async () => {
          throw new Error("unavailable");
        };
      const response = await f.chat(false, client.signal, { key: crypto.randomUUID() });
      expect(client.signal.aborted).toBe(true);
      expect(response.status).toBe(499);
      const request_id = response.headers.get("x-request-id")!;
      expect(await f.charges()).toEqual({ n: 1, u: 1, atoms: "15" });
      const [log] =
        await db`SELECT status, error_code, diagnostics FROM public.inference_request_logs WHERE request_id=${request_id}`;
      expect(log).toMatchObject({
        status: 499,
        error_code: "client_aborted",
        diagnostics: { outcome: "cancelled", client_http_status: null, client_transport: "http" },
      });
      if (offline) {
        runtime.ledger.markUnknown = mark;
        await db`UPDATE public.inference_request_logs SET started_at=now()-interval '16 minutes' WHERE request_id=${request_id}`;
        await db`UPDATE public.billing_holds SET closed_at=now()-interval '16 minutes' WHERE request_id=${request_id}`;
        await runtime.ledger.processReconciliation(1);
      }
      const cases = await runtime.ledger.queryReconciliationCases({ request_id, filter: "review" });
      expect(cases.data).toHaveLength(1);
      expect(cases.data[0]).toMatchObject({
        request_id,
        state: "SETTLED",
        delivery_review: { reason: "UNCONFIRMED" },
      });
      expect((await f.audit()).ok).toBe(true);
    } finally {
      runtime.ledger.markUnknown = mark;
      await runtime.close();
      await provider.server.stop(true);
    }
  },
);

test("cancellation before dispatch with unsuccessful inline release leaves funds frozen until TTL", async () => {
  const provider = fakeUpstream("cancel-before-dispatch");
  const runtime = createGatewayRuntime({ config: makeConfig(), db });
  const client = new AbortController();
  const acquire = runtime.ledger.acquireHold;
  const release = runtime.ledger.releaseHold;
  try {
    await runtime.start();
    const f = await setup(runtime, [provider], { maxAttempts: 1 });
    runtime.ledger.acquireHold = async (input) => {
      const result = await acquire(input);
      if (result.ok && !result.replayed) client.abort();
      return result;
    };
    runtime.ledger.releaseHold = async () => {
      throw new Error("temporarily unavailable");
    };
    const response = await f.chat(false, client.signal, { key: crypto.randomUUID() });
    expect(response.status).toBe(499);
    const request_id = response.headers.get("x-request-id")!;
    const state = async () =>
      (
        await db`SELECT state, supplier_holds->0->>'state' AS supplier FROM public.billing_holds WHERE request_id=${request_id} AND expires_at>now()`
      )[0];
    expect(await state()).toMatchObject({ state: "HELD", supplier: "HELD" });
    expect(provider.calls()).toBe(0);
    expect(
      (
        await db`SELECT status,details FROM public.inference_request_logs JOIN public.inference_attempt_diagnostics USING (request_id) WHERE request_id=${request_id}`
      )[0],
    ).toMatchObject({
      status: 499,
      details: {
        dispatch: "not_sent",
        gateway_error: { code: "client_aborted", stage: "request_prepare" },
      },
    });
    runtime.ledger.releaseHold = release;
    await runtime.ledger.processReconciliation(1);
    expect(await state()).toMatchObject({ state: "RELEASED", supplier: "RELEASED" });
    expect(await f.charges()).toEqual({ n: 0, u: 0, atoms: "0" });
    expect(await f.audit()).toMatchObject({ ok: true, open_holds: 0, unknown_holds: 0 });
  } finally {
    runtime.ledger.acquireHold = acquire;
    runtime.ledger.releaseHold = release;
    await runtime.close();
    await provider.server.stop(true);
  }
});

test.each(["CONFIRM_CHARGE", "REFUND_REMAINDER"])(
  "a client-side delivery dispute after HTTP 200 cannot enter review before %s",
  async (decision) => {
    const upstream = fakeUpstream("client-dispute");
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      await runtime.start();
      const f = await setup(runtime, [upstream], { maxAttempts: 1 });
      const response = await f.chat(false, undefined, { key: crypto.randomUUID() });
      expect(response.status).toBe(200);
      const request_id = response.headers.get("x-request-id")!;
      await response.body!.cancel();
      const report = {
        action: "OPEN_REVIEW",
        reason: "ticket 4: timeout before receiving headers",
      };
      const submit = (body: unknown) =>
        internalCall(
          runtime.internalApp,
          "POST",
          `/internal/v1/requests/${request_id}/resolve`,
          body,
        );
      const pending = async () =>
        (await runtime.ledger.queryReconciliationCases({ request_id, filter: "review" })).data;
      const billing = () => runtime.queries.getRequestBilling(request_id);
      const original = await billing();
      expect(original.charge).toMatchObject({
        customerAtoms: "15",
        supplierCostAtoms: "15",
        refundedAtoms: "0",
      });
      expect(await pending()).toHaveLength(0);
      expect(await submit({ ...report, reason: "   " })).toMatchObject({ status: 409 });
      expect(await submit({ action: decision, reason: "premature decision" })).toMatchObject({
        status: 409,
      });
      const results = await Promise.all([submit(report), submit(report)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results.map((r) => r.data.replayed).sort()).toEqual([false, true]);
      const cases = await pending();
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        request_id,
        delivery_review: {
          reason: "UNCONFIRMED",
          report: {
            reason: report.reason,
            actor: expect.any(String),
            reported_at: expect.any(String),
          },
        },
      });
      const active = await billing();
      expect(active.charge).toEqual(original.charge);
      expect(active.entries).toEqual(original.entries);
      expect(await submit({ ...report, reason: "different evidence" })).toMatchObject({
        status: 409,
        data: { error: { code: "reconcile_required_conflict" } },
      });
      expect(await submit({ ...report, supplier_cost_atoms: "1" })).toMatchObject({ status: 409 });
      expect(await submit({ action: decision, reason: "case reviewed" })).toMatchObject({
        status: 200,
        data: { replayed: false },
      });
      expect(await submit(report)).toMatchObject({ status: 200, data: { replayed: true } });
      expect(await pending()).toHaveLength(0);
      const closed = await billing();
      expect(closed.hold?.deliveryReview).toMatchObject({
        report: { reason: report.reason },
        decision,
        explanation: "case reviewed",
      });
      expect(closed.charge).toMatchObject({
        customerAtoms: "15",
        supplierCostAtoms: "15",
        refundedAtoms: decision === "CONFIRM_CHARGE" ? "0" : "15",
      });
      expect((await f.audit()).ok).toBe(true);
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);
