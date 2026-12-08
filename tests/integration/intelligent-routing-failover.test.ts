import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  CACHE_429_NOT_EXECUTED_FIXTURE,
  createIntelligentRoutingFixture,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
  tokenPrice,
  waitUntil,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irfg", false);

type Runtime = ReturnType<typeof createGatewayRuntime>;

function completion(content: string) {
  return Response.json({
    id: content,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
  });
}

async function setAdaptiveRouting(
  runtime: Runtime,
  model: string,
  adaptive: Record<string, unknown>,
) {
  expect(
    await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 16,
      adaptive_routing: {
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 2_000,
        ...adaptive,
      },
    }),
  ).toMatchObject({ status: 200 });
}

async function resetCircuit(runtime: Runtime, channelId: string) {
  expect(
    await internalCall(
      runtime.internalApp,
      "POST",
      `/internal/v1/channels/${channelId}/circuit/reset`,
      {},
    ),
  ).toMatchObject({ status: 200 });
}

test("a streaming primary that only sends pings fails over once its channel first-content timeout passes", async () => {
  const stalled = startMockUpstream("stalled-ping", () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("event: ping\ndata: {}\n\n"));
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  const backup = startMockUpstream("backup-stream");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream: stalled,
        cost: 5,
        routingPolicy: { timeouts: { first_content_timeout_ms: 1_000 } },
        retryPolicy: { retry_on_ambiguous: true },
      },
      { upstream: backup, cost: 5 },
    ]);
    const response = await request({ stream: true });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("backup-stream");
    expect(text).toContain("[DONE]");
    expect(stalled.calls()).toBe(1);
    expect(backup.calls()).toBe(1);
  } finally {
    await runtime.close();
    await Promise.all([stalled.stop(), backup.stop()]);
  }
});

test("symptom: a single streaming route with only a channel first-content timeout returned 504 instead of waiting for the remaining request budget", async () => {
  const slow = startMockUpstream("slow-first-content", async () => {
    await Bun.sleep(1_400);
    return new Response(
      [
        'data: {"id":"s","model":"m","choices":[{"index":0,"delta":{"content":"late but fine"},"finish_reason":null}]}\n\n',
        'data: {"id":"s","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}\n\n',
        "data: [DONE]\n\n",
      ].join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ firstByteTimeoutMs: 10_000 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream: slow,
        cost: 5,
        routingPolicy: { timeouts: { first_content_timeout_ms: 1_000 } },
      },
    ]);
    const response = await request({ stream: true });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(text).toContain("late but fine");
    expect(slow.calls()).toBe(1);
  } finally {
    await runtime.close();
    await slow.stop();
  }
});

test.each([
  { label: "short", content: "short", status: 200, backupCalls: 1 },
  {
    label: "above the 40 token ceiling",
    content: "word ".repeat(300),
    status: 504,
    backupCalls: 0,
  },
])(
  "an ambiguous timeout retries on the backup only when the request is $label",
  async ({ content, status, backupCalls }) => {
    const hang = startMockUpstream("hang", async () => {
      await Bun.sleep(600);
      return completion("too-late");
    });
    const backup = startMockUpstream("backup");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        {
          upstream: hang,
          cost: 5,
          retryPolicy: {
            attempt_timeout_ms: 150,
            retry_on_ambiguous: true,
            ambiguous_retry_max_input_tokens: 40,
          },
        },
        { upstream: backup, cost: 5 },
      ]);
      const response = await request({ messages: [{ role: "user", content }] });
      expect(response.status).toBe(status);
      await response.text();
      expect(backup.calls()).toBe(backupCalls);
    } finally {
      await runtime.close();
      await Promise.all([hang.stop(), backup.stop()]);
    }
  },
);

test("without a margin_guard a loss-making failover still serves the request", async () => {
  const failing = startMockUpstream("failing", () =>
    Response.json({ error: { message: "down" } }, { status: 503 }),
  );
  const expensive = startMockUpstream("expensive");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      { upstream: failing, cost: 50 },
      { upstream: expensive, cost: 200 },
    ]);
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("expensive");
    expect(expensive.calls()).toBe(1);
  } finally {
    await runtime.close();
    await Promise.all([failing.stop(), expensive.stop()]);
  }
});

test("symptom: a no_loss margin guard only checked failovers, so a loss-making first-choice route was still dispatched", async () => {
  const expensive = startMockUpstream("expensive");
  const cheap = startMockUpstream("cheap");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { model, request } = await seedRoutingProperty(runtime, [
      { upstream: expensive, cost: 200 },
      { upstream: cheap, cost: 50 },
    ]);
    await setAdaptiveRouting(runtime, model, { margin_guard: { default_mode: "no_loss" } });
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("cheap");
    expect(expensive.calls()).toBe(0);
    expect(cheap.calls()).toBe(1);
  } finally {
    await runtime.close();
    await Promise.all([expensive.stop(), cheap.stop()]);
  }
});

test("a no_loss margin guard rejects a request whose only route loses money with margin_guard_blocked", async () => {
  const expensive = startMockUpstream("expensive");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { model, request } = await seedRoutingProperty(runtime, [
      { upstream: expensive, cost: 200 },
    ]);
    await setAdaptiveRouting(runtime, model, { margin_guard: { default_mode: "no_loss" } });
    const response = await request();
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "margin_guard_blocked",
    );
    expect(expensive.calls()).toBe(0);
  } finally {
    await runtime.close();
    await expensive.stop();
  }
});

test("budgeted subsidy admits loss-making failovers until the hourly budget is spent and records warn and exhausted events", async () => {
  const failing = startMockUpstream("failing", () =>
    Response.json({ error: { message: "down" } }, { status: 503 }),
  );
  const expensive = startMockUpstream("expensive");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { model, channels, request } = await seedRoutingProperty(runtime, [
      { upstream: failing, cost: 50 },
      { upstream: expensive, cost: 110 },
    ]);
    await setAdaptiveRouting(runtime, model, {
      margin_guard: {
        default_mode: "budgeted_subsidy",
        max_loss_per_request_atoms: "15",
        max_loss_per_hour_atoms: "20",
      },
    });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      await resetCircuit(runtime, channels[0]!);
      const response = await request();
      statuses.push(response.status);
      await response.text();
    }
    expect(statuses).toEqual([200, 200, 503]);
    expect(expensive.calls()).toBe(2);

    await runtime.healthCollector.flush();
    const events = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/health/channels/events?channel_id=${channels[1]}`,
    );
    const types = (events.data.items as { event_type: string }[]).map((e) => e.event_type);
    expect(types).toContain("SUBSIDY_BUDGET_WARN");
    expect(types).toContain("SUBSIDY_BUDGET_EXHAUSTED");
  } finally {
    await runtime.close();
    await Promise.all([failing.stop(), expensive.stop()]);
  }
});

test.each([
  { enabled: false, primaryCalls: 1, backupCalls: 1, content: "backup" },
  { enabled: true, primaryCalls: 2, backupCalls: 0, content: "in-place-cache-ok" },
])(
  "a cache-bearing short 429 on the sticky primary with in-place retry enabled=$enabled",
  async ({ enabled, primaryCalls, backupCalls, content }) => {
    const short429 = startMockUpstream("short-429", (_req, call) =>
      call === 1
        ? Response.json(
            { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals, message: "rate limited" } },
            { status: 429, headers: { "retry-after": "1" } },
          )
        : completion("in-place-cache-ok"),
    );
    const backup = startMockUpstream("backup");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { channels, request } = await seedRoutingProperty(runtime, [
        {
          upstream: short429,
          cost: 5,
          supplierPricing: tokenPrice("1", "1", "1"),
          adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
          retryPolicy: {
            total_first_content_budget_ms: 10_000,
            ...(enabled ? { cache_429_in_place_retry: { enabled: true } } : {}),
          },
        },
        { upstream: backup, cost: 5 },
      ]);
      const response = await request(
        {
          messages: [
            {
              role: "system",
              content: [
                {
                  type: "text",
                  text: "You are a helpful coding assistant.",
                  cache_control: { type: "ephemeral" },
                },
              ],
            },
            { role: "user", content: "hello" },
          ],
        },
        { "x-session-id": "cache-session" },
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(content);
      expect(short429.calls()).toBe(primaryCalls);
      expect(backup.calls()).toBe(backupCalls);
      if (enabled) {
        await runtime.healthCollector.flush();
        const summary = await internalCall(
          runtime.internalApp,
          "GET",
          `/internal/v1/health/channels/summary?window=1h&channel_id=${channels[0]}`,
        );
        expect(
          (summary.data.channels as Record<string, unknown>[])[0]!.in_place_cache_retries,
        ).toBe(1);
      }
    } finally {
      await runtime.close();
      await Promise.all([short429.stop(), backup.stop()]);
    }
  },
);

test("symptom: an in-place 429 retry loses one dispatch's diagnostic and provider request id", async () => {
  const short429 = startMockUpstream("short-429-id", (_req, call) =>
    call === 1
      ? Response.json(
          { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals, message: "rate limited" } },
          { status: 429, headers: { "retry-after": "1", "x-vendor-request-id": "vendor-429" } },
        )
      : Response.json(
          {
            id: "ok",
            object: "chat.completion",
            model: "m",
            choices: [
              { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          },
          { headers: { "x-vendor-request-id": "vendor-ok" } },
        ),
  );
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream: short429,
        cost: 5,
        retryPolicy: {
          total_first_content_budget_ms: 10_000,
          cache_429_in_place_retry: { enabled: true, min_input_tokens: 1 },
        },
        supplierPricing: tokenPrice("1", "1", "1"),
        adapterOverrides: {
          reconciliation_response_id_header: "x-vendor-request-id",
          error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE],
        },
      },
    ]);
    const response = await request(
      {
        messages: [
          {
            role: "system",
            content: [{ type: "text", text: "cached", cache_control: { type: "ephemeral" } }],
          },
          { role: "user", content: "hello" },
        ],
      },
      { "x-session-id": "cache-id-session" },
    );
    expect(response.status).toBe(200);
    await response.text();
    expect(short429.calls()).toBe(2);
    const requestId = response.headers.get("x-request-id")!;
    const [hold] = await fx.db<
      {
        state: string;
        supplier_holds: { attempt_id: string; state: string; provider_request_id?: string }[];
      }[]
    >`
      SELECT state, supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}::uuid
    `;
    expect(hold?.state).toBe("SETTLED");
    const attempts = hold!.supplier_holds;
    expect(
      attempts.map(({ state, provider_request_id }) => ({ state, provider_request_id })),
    ).toEqual([
      { state: "RELEASED", provider_request_id: "vendor-429" },
      { state: "SETTLED", provider_request_id: "vendor-ok" },
    ]);
    expect(attempts[0]!.attempt_id).not.toBe(attempts[1]!.attempt_id);
    const [diagnostics, charge] = await Promise.all([
      fx.db<{ attempt_id: string; status: number }[]>`
        SELECT attempt_id, (details->>'upstream_status')::int AS status
        FROM public.inference_attempt_diagnostics WHERE request_id = ${requestId}::uuid
      `,
      fx.db<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM public.billing_charges WHERE request_id = ${requestId}::uuid`,
    ]);
    expect(new Map(diagnostics.map(({ attempt_id, status }) => [attempt_id, status]))).toEqual(
      new Map([
        [attempts[0]!.attempt_id, 429],
        [attempts[1]!.attempt_id, 200],
      ]),
    );
    expect(charge[0]?.n).toBe(1);
  } finally {
    await runtime.close();
    await short429.stop();
  }
});

test.each([19, 20, 21])(
  "ambiguous retry applies the %i atom ceiling to the funded route it actually dispatches",
  async (ceiling) => {
    const primary = startMockUpstream("timeout", async (request) => {
      await Promise.race([
        Bun.sleep(500),
        new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => resolve(), { once: true }),
        ),
      ]);
      return Response.json({});
    });
    const unfunded = startMockUpstream("unfunded");
    const funded = startMockUpstream("funded");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        {
          upstream: primary,
          cost: 2,
          retryPolicy: {
            attempt_timeout_ms: 150,
            retry_on_ambiguous: true,
            ambiguous_retry_max_cost_atoms: String(ceiling),
          },
        },
        { upstream: unfunded, cost: 5, funded: false },
        { upstream: funded, cost: 20 },
      ]);
      const response = await request();
      expect(response.status).toBe(ceiling < 20 ? 504 : 200);
      await response.text();
      expect(primary.calls()).toBe(1);
      expect(unfunded.calls()).toBe(0);
      expect(funded.calls()).toBe(ceiling < 20 ? 0 : 1);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), unfunded.stop(), funded.stop()]);
    }
  },
);

test.each([0, 240])(
  "a %i ms first response still returns the actual stream channel header",
  async (delay) => {
    const source = startMockUpstream("slow-header", async () => {
      if (delay) await Bun.sleep(delay);
      return new Response(
        [
          'data: {"id":"slow","model":"m","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\n',
          'data: {"id":"slow","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n',
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({
        attemptTimeoutMs: 150,
        defaultFirstContentTimeoutMs: 150,
      }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const {
        channels: [channelId],
        request,
      } = await seedRoutingProperty(runtime, [
        { upstream: source, cost: 2, retryPolicy: { first_content_timeout_ms: 1000 } },
      ]);
      const channel = runtime.snapshot.get().channels.get(channelId!)!;
      const result = await request({ stream: true });
      expect(result.status).toBe(200);
      expect(await result.text()).toContain("[DONE]");
      expect(result.headers.get("x-gateway-channel")).toBe(channel.name);
      expect(source.calls()).toBe(1);
    } finally {
      await runtime.close();
      await source.stop();
    }
  },
);

test.each([200, 400])(
  "failover health classifies the backup by its final HTTP %i outcome",
  async (status) => {
    const primary = startMockUpstream("failed", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const backup =
      status === 200
        ? startMockUpstream("backup")
        : startMockUpstream("reject", () =>
            Response.json({ error: { message: "invalid operation" } }, { status: 400 }),
          );
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { channels, request } = await seedRoutingProperty(runtime, [
        { upstream: primary, cost: 2 },
        { upstream: backup, cost: 3 },
      ]);
      const response = await request();
      expect(response.status).toBe(status);
      await response.text();
      await runtime.healthCollector.flush();
      const summary = await internalCall(
        runtime.internalApp,
        "GET",
        `/internal/v1/health/channels/summary?channel_id=${channels[1]}`,
      );
      expect(summary.status).toBe(200);
      expect(summary.data.overall).toMatchObject({
        attempts_total: 1,
        failover_in_success_total: status === 200 ? 1 : 0,
      });
      expect(primary.calls()).toBe(1);
      expect(backup.calls()).toBe(1);
      if (status === 200) {
        const requestId = response.headers.get("x-request-id");
        const lookup = () =>
          internalCall(
            runtime.internalApp,
            "GET",
            `/internal/v1/request-logs?request_id=${requestId}`,
          );
        await waitUntil(async () => {
          const records = await lookup();
          return (
            Array.isArray(records.data.items) &&
            records.data.items.some((item) => item.request_id === requestId)
          );
        });
        const records = await lookup();
        expect(records.data.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              request_id: requestId,
              status: 200,
              channel_id: channels[1],
              failure_kind: null,
              attempts: [
                expect.objectContaining({ status: 503 }),
                expect.objectContaining({ status: 200 }),
              ],
            }),
          ]),
        );
      }
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test.each([1000, 1800])(
  "a route total_first_content_budget_ms of %i ms bounds the request under a longer gateway deadline",
  async (budget) => {
    const source = startMockUpstream("slow-response", async () => {
      await Bun.sleep(1300);
      return Response.json({
        id: "slow-completion",
        model: "m",
        choices: [
          { index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" },
        ],
      });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ firstByteTimeoutMs: 1_800_000 }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        { upstream: source, cost: 2, retryPolicy: { total_first_content_budget_ms: budget } },
      ]);
      const result = await request();
      expect(result.status).toBe(budget < 1300 ? 504 : 200);
      await result.text();
      expect(source.calls()).toBe(1);
    } finally {
      await runtime.close();
      await source.stop();
    }
  },
);

test("a subsidized backup completing after a short 429 does not become the sticky primary", async () => {
  const billedCompletion = (content: string) =>
    Response.json({
      id: content,
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 9, total_tokens: 109 },
    });
  const primary = startMockUpstream("primary", (_request, calls) =>
    calls === 1
      ? Response.json({ error: { message: "not authorized" } }, { status: 401 })
      : billedCompletion("primary recovered"),
  );
  const backup = startMockUpstream("backup", (_request, calls) =>
    calls === 1
      ? Response.json(
          { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals, message: "rate limited" } },
          {
            status: 429,
            headers: { "retry-after": "1" },
          },
        )
      : billedCompletion("subsidized backup"),
  );
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { model, channels, request } = await seedRoutingProperty(runtime, [
      { upstream: primary, cost: 2 },
      {
        upstream: backup,
        cost: 2,
        supplierPricing: tokenPrice("4", "4", "2"),
        adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
        retryPolicy: { cache_429_in_place_retry: { enabled: true, min_input_tokens: 0 } },
      },
    ]);
    expect(
      await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 16,
        adaptive_routing: {
          operations: ["chat"],
          mode: "active",
          execution_policy: "route",
          first_content_target_ms: 2_000,
          margin_guard: {
            default_mode: "budgeted_subsidy",
            max_loss_per_request_atoms: "1000000",
            max_loss_per_hour_atoms: "1000000",
            currency: "USD",
          },
        },
      }),
    ).toMatchObject({ status: 200 });
    const headers = { "x-session-id": "billing-cache-affinity" };
    const first = await request({}, headers);
    const firstBody = await first.text();
    expect(first.status, firstBody + ` upstream counts ${primary.calls()}/${backup.calls()}`).toBe(
      200,
    );
    expect(firstBody).toContain("subsidized backup");
    expect(backup.calls()).toBe(2);
    expect(
      await internalCall(
        runtime.internalApp,
        "POST",
        `/internal/v1/channels/${channels[0]}/circuit/reset`,
        {},
      ),
    ).toMatchObject({ status: 200 });
    const second = await request({}, headers);
    expect(second.status).toBe(200);
    expect(await second.text()).toContain("primary recovered");
    expect(primary.calls()).toBe(2);
    expect(backup.calls()).toBe(2);
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});
