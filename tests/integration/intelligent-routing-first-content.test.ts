import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createPingOnlyStallResponse } from "../../apps/mock-providers/src/providers/agent-failover.ts";
import {
  createIntelligentRoutingFixture,
  seedRoutingProperty,
  startMockUpstream,
  waitUntil,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("first_content");

test.each([false, true])(
  "symptom: heartbeat bypassed the route first-content deadline when an ineligible backup exists=%p",
  async (withBackup) => {
    const primary = startMockUpstream("only-heartbeats", (request) =>
      createPingOnlyStallResponse(request, 1_650, "heartbeat"),
    );
    const backup = startMockUpstream("standby");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ streamEstimatedSettlement: false }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        {
          upstream: primary,
          cost: 5,
          retryPolicy: { first_content_timeout_ms: 1_000, retry_on_ambiguous: false },
        },
        ...(withBackup ? [{ upstream: backup, cost: 5 }] : []),
      ]);
      const response = await request({ stream: true });
      const body = await response.text();
      expect(response.status, body).toBe(504);
      expect(JSON.parse(body)).toMatchObject({ error: { code: "upstream_timeout" } });
      expect(backup.calls()).toBe(0);
      const [billing] = await fx.db`
        SELECT
          (SELECT count(*)::int FROM public.billing_charges WHERE request_id = hold.request_id) AS charges,
          hold.supplier_holds
        FROM public.billing_holds hold WHERE hold.request_id = ${response.headers.get("x-request-id")}::uuid
      `;
      expect(billing).toMatchObject({ charges: 0, supplier_holds: [{ state: "UNKNOWN" }] });
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test("symptom: a bare stream sentinel committed 200 before validating empty completion", async () => {
  const upstream = startMockUpstream(
    "bare-sentinel",
    () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }),
  );
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      { upstream, cost: 5, retryPolicy: { first_content_timeout_ms: 1_000 } },
    ]);
    const response = await request({ stream: true });
    const body = await response.text();
    expect(response.status, body).toBe(502);
    expect(JSON.parse(body)).toMatchObject({ error: { code: "stream_truncated" } });
  } finally {
    await runtime.close();
    await upstream.stop();
  }
});

test.each([
  { delay: 800, status: 200 },
  { delay: 1_030, status: 504 },
])(
  "first usable stream content at $delay ms produces HTTP $status under a 1 s route deadline",
  async ({ delay, status }) => {
    const upstream = startMockUpstream("deadline-edge", () => {
      const encoder = new TextEncoder();
      let timeout: ReturnType<typeof setTimeout>;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"index":0,"delta":{"role":"assistant"}}]}\n\n'),
          );
          timeout = setTimeout(() => {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"index":0,"delta":{"content":"answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n' +
                  "data: [DONE]\n\n",
              ),
            );
            controller.close();
          }, delay);
        },
        cancel() {
          clearTimeout(timeout);
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        { upstream, cost: 5, retryPolicy: { first_content_timeout_ms: 1_000 } },
      ]);
      const response = await request({ stream: true });
      const body = await response.text();
      expect(response.status, body).toBe(status);
      if (status === 200) {
        expect(body.split('"content":"answer"').length - 1).toBe(1);
        expect(body).toContain("data: [DONE]");
      } else {
        expect(JSON.parse(body)).toMatchObject({ error: { code: "upstream_timeout" } });
      }
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);

test.each([false, true])(
  "symptom: route-level first-content timeouts open the shared channel circuit (headers sent=%p)",
  async (sendHeaders) => {
    const primary = startMockUpstream("slow", async (request, count) => {
      if (count > 3)
        return new Response(
          'data: {"choices":[{"index":0,"delta":{"content":"recovered"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n' +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      if (sendHeaders) return createPingOnlyStallResponse(request, 1_650, "slow");
      await Bun.sleep(1_500);
      return new Response(null, { status: 204 });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        { upstream: primary, cost: 5, retryPolicy: { first_content_timeout_ms: 1_000 } },
      ]);
      const failures = await Promise.all(
        Array.from({ length: 3 }, () => request({ stream: true })),
      );
      for (const failure of failures) {
        expect(failure.status).toBe(504);
        expect(await failure.json()).toMatchObject({ error: { code: "upstream_timeout" } });
      }
      const recovered = await request({ stream: true });
      const body = await recovered.text();
      expect(recovered.status, body).toBe(200);
      expect(body).toContain("recovered");
      expect(primary.calls()).toBe(4);
    } finally {
      await runtime.close();
      await primary.stop();
    }
  },
);

test("symptom: a heartbeat event hides a configured provider rejection", async () => {
  const primary = startMockUpstream(
    "in-band-rejection",
    () =>
      new Response('event: ping\ndata: {"error":{"code":"insufficient_quota"}}\n\n', {
        headers: { "content-type": "text/event-stream" },
      }),
  );
  const backup = startMockUpstream("backup");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream: primary,
        cost: 5,
        retryPolicy: { first_content_timeout_ms: 1_000, retry_on_ambiguous: false },
        adapterOverrides: {
          error_rules: [
            {
              path: "error.code",
              equals: "insufficient_quota",
              retry_kind: "auth_error",
              execution: "NOT_EXECUTED",
            },
          ],
        },
      },
      { upstream: backup, cost: 5 },
    ]);
    const response = await request({ stream: true });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    expect(body).toContain('"content":"backup"');
    expect(backup.calls()).toBe(1);
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});

test.each([false, true])(
  "symptom: a local provider identity write blocks first-content readiness or ignores cancellation (abort=%p)",
  async (abort) => {
    const requested = Promise.withResolvers<void>();
    const sendReply = Promise.withResolvers<void>();
    const upstream = startMockUpstream("tracked-supplier", async () => {
      requested.resolve();
      await sendReply.promise;
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n' +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream", "x-request-id": "supplier-invoice-5" } },
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    const client = new AbortController();
    let pending: Promise<Response> | undefined;
    try {
      await runtime.start();
      const { request, model } = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 5,
          retryPolicy: { first_content_timeout_ms: 1_000 },
          adapterOverrides: { reconciliation_response_id_header: "x-request-id" },
        },
      ]);
      const pendingResponse = (pending = Promise.resolve(
        request({ stream: true }, {}, client.signal),
      ));
      await requested.promise;
      await fx.db.begin(async (tx) => {
        const [lock] =
          await tx`SELECT pg_backend_pid() AS pid FROM public.billing_holds WHERE model = ${model} FOR UPDATE`;
        sendReply.resolve();
        await waitUntil(async () => {
          const [row] = await fx.db`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND ${lock!.pid}::int=ANY(pg_blocking_pids(pid))
        ) AS waiting`;
          return row?.waiting === true;
        });
        await Bun.sleep(1_080);
        if (abort) client.abort();
      });
      const response = await pendingResponse;
      const body = await response.text();
      if (abort) {
        expect(response.status, body).toBe(499);
        const [rows] = await fx.db`
        SELECT count(c.request_id)::int AS charges
        FROM public.billing_holds h LEFT JOIN public.billing_charges c USING (request_id)
        WHERE h.model = ${model}
      `;
        expect(rows?.charges).toBe(0);
      } else {
        expect(response.status, body).toBe(200);
        expect(body).toContain('"content":"answer"');
        expect(body).toContain("data: [DONE]");
      }
    } finally {
      sendReply.resolve();
      await pending?.catch(() => undefined);
      await runtime.close();
      await upstream.stop();
    }
  },
);

test("a channel first-content timeout applies to the final route when relaxation is explicitly disabled", async () => {
  const upstream = startMockUpstream("channel-clock", (request) =>
    createPingOnlyStallResponse(request, 1_650, "channel-clock"),
  );
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ firstByteTimeoutMs: 5_000 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream,
        cost: 5,
        routingPolicy: { timeouts: { first_content_timeout_ms: 1_000 } },
        retryPolicy: { allow_final_attempt_no_abort: false },
      },
    ]);
    const response = await request({ stream: true });
    const body = await response.text();
    expect(response.status, body).toBe(504);
    expect(JSON.parse(body)).toMatchObject({ error: { code: "upstream_timeout" } });
  } finally {
    await runtime.close();
    await upstream.stop();
  }
});
