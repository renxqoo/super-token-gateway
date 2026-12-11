import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  CACHE_429_NOT_EXECUTED_FIXTURE,
  createIntelligentRoutingFixture,
  seedRoutingProperty,
  internalCall,
  startMockUpstream,
  tokenPrice,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_retry_budget");
const fallbackFxRateId = crypto.randomUUID();
test("symptom: a cache retry consumes the time needed by a healthy backup", async () => {
  const primary = startMockUpstream("short-retry", () =>
    Response.json(
      { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
      { status: 429, headers: { "retry-after": "1.4" } },
    ),
  );
  const backup = startMockUpstream("slower-healthy-backup", async () => {
    await Bun.sleep(1350);
    const chunk = {
      id: "backup",
      object: "chat.completion.chunk",
      model: "m",
      choices: [{ index: 0, delta: { content: "backup complete" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ firstByteTimeoutMs: 2600 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream: primary,
        cost: 1,
        supplierPricing: tokenPrice("1", "1", "1"),
        retryPolicy: {
          first_content_timeout_ms: 2600,
          total_first_content_budget_ms: 2600,
          cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 1600 },
        },
        adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
      },
      {
        upstream: backup,
        cost: 2,
        retryPolicy: { first_content_timeout_ms: 2600, total_first_content_budget_ms: 2600 },
      },
    ]);
    const response = await request({ stream: true }, { "x-session-id": "short-retry" });
    const stream = await response.text();
    expect(response.status, stream).toBe(200);
    expect(stream).toContain("backup complete");
    expect(stream).toContain("data: [DONE]");
    expect(primary.calls()).toBe(1);
    expect(backup.calls()).toBe(1);
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});

test("a second route to the throttled channel does not reserve a failover window", async () => {
  const source = startMockUpstream("two-model-routes", (_request, call) =>
    call === 1
      ? Response.json(
          { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
          { status: 429, headers: { "retry-after": "1.5" } },
        )
      : Response.json({
          id: "recovered",
          model: "m",
          choices: [
            { index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
  );
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ firstByteTimeoutMs: 2800 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { model, request } = await seedRoutingProperty(runtime, [
      {
        upstream: source,
        cost: 1,
        supplierPricing: tokenPrice("1", "1", "1"),
        retryPolicy: {
          cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 1700 },
        },
        adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
      },
    ]);
    const [primary] = runtime.snapshot.get().routesByModel.get(model)!;
    const added = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: primary!.channel_id,
      upstream_model: "another-upstream-model",
      operation_allowlist: ["chat"],
      billing_price_id: primary!.billing_price_id,
      cost_version_id: primary!.cost_version_id,
      priority: 0,
    });
    expect(added.status).toBe(200);
    const response = await request({}, { "x-session-id": "short-retry" });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("done");
    expect(source.calls()).toBe(2);
  } finally {
    await runtime.close();
    await source.stop();
  }
});

test.each([
  [50, true],
  [51, true],
  [50, false],
  [51, false],
] as const)(
  "symptom: a rejected backup lets supplier cost %i bypass the UNKNOWN ceiling of 50 atoms (unfunded=%s)",
  async (cost, unfunded) => {
    const primary = startMockUpstream("ambiguous-primary", async () => {
      await Bun.sleep(400);
      return Response.json({});
    });
    const rejected = startMockUpstream("rejected-backup", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const backup = startMockUpstream("funded-backup");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(runtime, [
        {
          upstream: primary,
          cost: 5,
          retryPolicy: {
            first_content_timeout_ms: 100,
            retry_on_ambiguous: true,
            ambiguous_retry_max_input_tokens: 64,
            ambiguous_retry_max_cost_atoms: "50",
            max_attempts: 3,
          },
        },
        { upstream: rejected, cost: 5, unfunded, retryPolicy: {} },
        { upstream: backup, cost, retryPolicy: {} },
      ]);
      const response = await fixture.request({}, {});
      await response.text();
      expect(primary.calls()).toBe(1);
      expect(rejected.calls()).toBe(unfunded ? 0 : 1);
      expect(backup.calls()).toBe(cost === 50 ? 1 : 0);
      expect(response.status).toBe(cost === 50 ? 200 : unfunded ? 504 : 502);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), rejected.stop(), backup.stop()]);
    }
  },
);

test.each([
  [100, "WEIGHTED"],
  [101, "WEIGHTED"],
  [100, "ROUND_ROBIN"],
  [101, "ROUND_ROBIN"],
] as const)(
  "symptom: a second request bypasses the no-loss guard when the primary is OPEN and backup costs %i (%s)",
  async (cost, routingStrategy) => {
    const primary = startMockUpstream("open-primary", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const backup = startMockUpstream("fallback-after-open");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
      routerOptions: { failureThreshold: 1, baseOpenMs: 30_000 },
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(
        runtime,
        [
          { upstream: primary, cost: 5, retryPolicy: {} },
          { upstream: backup, cost, retryPolicy: {} },
        ],
        undefined,
        routingStrategy,
      );
      for (let index = 0; index < 2; index++) {
        const response = await fixture.request({}, {});
        await response.text();
        expect(response.status, "request " + (index + 1)).toBe(cost === 100 ? 200 : 503);
        expect(primary.calls()).toBe(1);
        expect(backup.calls()).toBe(cost === 100 ? index + 1 : 0);
      }
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test.each(["route", "channel", "default"] as const)(
  "symptom: a ping-only final SSE attempt ignores its first-content deadline (%s policy)",
  async (policy) => {
    const upstream = startMockUpstream("ping-only", () => {
      const data = new TextEncoder().encode(": ping\n\n");
      let timer: ReturnType<typeof setInterval>;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(data);
            timer = setInterval(() => controller.enqueue(data), 100);
          },
          cancel() {
            clearInterval(timer);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ defaultFirstContentTimeoutMs: 1000 }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 10,
          retryPolicy: policy === "route" ? { first_content_timeout_ms: 1000 } : {},
          ...(policy === "channel"
            ? { channelPolicy: { timeouts: { first_content_timeout_ms: 1000 } } }
            : {}),
        },
      ]);
      const watchdog = AbortSignal.timeout(3500);
      const response = await fixture.request({ stream: true }, {}, watchdog);
      const wire = await response.text();
      expect(watchdog.aborted).toBe(false);
      expect(wire).toContain("upstream_timeout");
      expect(wire).not.toContain("[DONE]");
      expect(upstream.calls()).toBe(1);
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);

test.each([1, 3])(
  "symptom: %i saturated fallback requests exhaust subsidy without dispatch",
  async (rejections) => {
    const primary = startMockUpstream("subsidy-primary", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const backup = startMockUpstream("subsidized-backup");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(
        runtime,
        [
          { upstream: primary, cost: 10, retryPolicy: {} },
          { upstream: backup, cost: 110, concurrency: 1, retryPolicy: {} },
        ],
        {
          operations: ["chat"],
          mode: "active",
          execution_policy: "route",
          first_content_target_ms: 1000,
          fallback_margin_policy: {
            default_mode: "budgeted_subsidy",
            max_loss_per_request_atoms: "10",
            max_loss_per_hour_atoms: "10",
          },
        },
      );
      const held = await runtime.cluster.acquireRateLimit(
        "channel:" + fixture.channels[1],
        { concurrency: 1, rpm: 100, tpm: Number.MAX_SAFE_INTEGER },
        1,
        30_000,
      );
      expect(held.ok).toBe(true);
      if (!held.ok) throw new Error("Could not occupy backup capacity");
      try {
        for (let index = 0; index < rejections; index++) {
          const response = await fixture.request({}, {});
          expect(response.status).toBe(429);
          await response.text();
        }
        expect(backup.calls()).toBe(0);
      } finally {
        await held.release?.();
      }
      const delivered = await fixture.request({}, {});
      expect(delivered.status).toBe(200);
      expect(await delivered.text()).toContain("subsidized-backup");
      const after = await fixture.request({}, {});
      expect(after.status).toBe(503);
      expect(await after.json()).toMatchObject({ error: { code: "margin_guard_blocked" } });
      expect(backup.calls()).toBe(1);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test.each([300, 600])(
  "symptom: a streamed response with a %i ms content delay is measured at HTTP headers",
  async (delay) => {
    const encoder = new TextEncoder();
    const upstream = startMockUpstream("delayed-ttft", () => {
      let timer: ReturnType<typeof setTimeout>;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(": ping\n\n"));
            timer = setTimeout(() => {
              controller.enqueue(
                encoder.encode(
                  [
                    'data: {"id":"resp","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"delayed text"}}]}',
                    'data: {"id":"resp","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
                    "data: [DONE]",
                    "",
                  ].join("\n\n"),
                ),
              );
              controller.close();
            }, delay);
          },
          cancel() {
            clearTimeout(timer);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(runtime, [{ upstream, cost: 10, retryPolicy: {} }]);
      const response = await fixture.request({ stream: true }, {});
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("delayed text");
      await runtime.healthCollector.flush();
      const summary = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/health/channels/summary?channel_id=" + fixture.channels[0],
      );
      expect(summary.status).toBe(200);
      expect(summary.data.overall).toMatchObject({ success_total: 1 });
      const { avg_ttft_ms } = summary.data.overall as { avg_ttft_ms: number };
      expect(avg_ttft_ms).toBeGreaterThanOrEqual(delay - 20);
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);

test.each([
  { cost: 25, fx: false, sends: false },
  { cost: 25, fx: true, sends: true },
  { cost: 26, fx: true, sends: false },
])(
  "symptom: EUR quote $cost bypasses the attempted route's USD ceiling (FX configured=$fx)",
  async ({ cost, fx: hasFx, sends }) => {
    const primary = startMockUpstream("usd-ambiguous", async () => {
      await Bun.sleep(400);
      return Response.json({});
    });
    const backup = startMockUpstream("eur-fallback");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      if (hasFx) {
        const rate = await internalCall(runtime.internalApp, "POST", "/internal/v1/fx-rates", {
          id: fallbackFxRateId,
          base_currency: "EUR",
          quote_currency: "USD",
          rate_numerator: "2",
          rate_denominator: "1",
          effective_from: "2026-01-01T00:00:00.000Z",
        });
        expect([200, 201]).toContain(rate.status);
      }
      const fixture = await seedRoutingProperty(runtime, [
        {
          upstream: primary,
          cost: 10,
          retryPolicy: {
            first_content_timeout_ms: 100,
            retry_on_ambiguous: true,
            ambiguous_retry_max_cost_atoms: "50",
          },
        },
        { upstream: backup, cost, supplierCurrency: "EUR", retryPolicy: {} },
      ]);
      const result = await fixture.request({}, {});
      expect(result.status).toBe(sends ? 200 : 504);
      await result.text();
      expect(primary.calls()).toBe(1);
      expect(backup.calls()).toBe(sends ? 1 : 0);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test.each([104, 105])(
  "symptom: successive fallbacks bypass the request subsidy cap with final cost %i",
  async (cost) => {
    const primary = startMockUpstream("cap-primary", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const firstBackup = startMockUpstream("cap-first", async () => {
      await Bun.sleep(400);
      return Response.json({});
    });
    const lastBackup = startMockUpstream("cap-final");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(
        runtime,
        [
          { upstream: primary, cost: 10, retryPolicy: { max_attempts: 3 } },
          {
            upstream: firstBackup,
            cost: 106,
            retryPolicy: { first_content_timeout_ms: 100, retry_on_ambiguous: true },
          },
          { upstream: lastBackup, cost, retryPolicy: {} },
        ],
        {
          operations: ["chat"],
          mode: "active",
          execution_policy: "route",
          first_content_target_ms: 1000,
          fallback_margin_policy: {
            default_mode: "budgeted_subsidy",
            max_loss_per_request_atoms: "10",
            max_loss_per_hour_atoms: "100",
          },
        },
      );
      const response = await fixture.request({}, {});
      expect(response.status).toBe(cost === 104 ? 200 : 503);
      if (cost === 104) expect(await response.text()).toContain("cap-final");
      else expect(await response.json()).toMatchObject({ error: { code: "margin_guard_blocked" } });
      expect(primary.calls()).toBe(1);
      expect(firstBackup.calls()).toBe(1);
      expect(lastBackup.calls()).toBe(cost === 104 ? 1 : 0);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), firstBackup.stop(), lastBackup.stop()]);
    }
  },
);

test.each(["content", "reasoning_content"] as const)(
  "symptom: a non-adaptive stream times out after its first %s arrives on time",
  async (field) => {
    const encoder = new TextEncoder();
    const upstream = startMockUpstream("prompt-then-long-stream", () => {
      let timer: ReturnType<typeof setTimeout>;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                "data: " +
                  JSON.stringify({
                    id: "resp",
                    object: "chat.completion.chunk",
                    model: "m",
                    choices: [{ index: 0, delta: { [field]: "first text" } }],
                  }) +
                  "\n\n",
              ),
            );
            timer = setTimeout(() => {
              controller.enqueue(
                encoder.encode(
                  'data: {"id":"resp","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\ndata: [DONE]\n\n',
                ),
              );
              controller.close();
            }, 1300);
          },
          cancel() {
            clearTimeout(timer);
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ defaultFirstContentTimeoutMs: 1000 }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(
        runtime,
        [{ upstream, cost: 10, retryPolicy: {} }],
        undefined,
        "ROUND_ROBIN",
      );
      const response = await fixture.request({ stream: true }, {});
      expect(response.status).toBe(200);
      const wire = await response.text();
      if (field === "content") expect(wire).toContain("first text");
      expect(wire).toContain("[DONE]");
      expect(wire).not.toContain("upstream_timeout");
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);

test.each([false, true])(
  "symptom: default no-loss sends an unpriced foreign fallback (availability override=%s)",
  async (availabilityFirst) => {
    const primary = startMockUpstream("known-primary-failure", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const backup = startMockUpstream("unpriced-fx-fallback");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(
        runtime,
        [
          { upstream: primary, cost: 10, retryPolicy: {} },
          { upstream: backup, cost: 1000, supplierCurrency: "GBP", retryPolicy: {} },
        ],
        availabilityFirst
          ? {
              operations: ["chat"],
              mode: "active",
              execution_policy: "route",
              first_content_target_ms: 1000,
              fallback_margin_policy: { default_mode: "availability_first" },
            }
          : undefined,
      );
      const response = await fixture.request({}, {});
      expect(response.status).toBe(availabilityFirst ? 200 : 503);
      if (availabilityFirst) expect(await response.text()).toContain("unpriced-fx-fallback");
      else expect(await response.json()).toMatchObject({ error: { code: "margin_guard_blocked" } });
      expect(primary.calls()).toBe(1);
      expect(backup.calls()).toBe(availabilityFirst ? 1 : 0);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

const pointsMarginAnchorId = crypto.randomUUID();
test.each([
  { eurCost: 45, status: 200 },
  { eurCost: 55, status: 503 },
])(
  "symptom: the USD margin guard misclassifies a points fallback costing $eurCost EUR atoms",
  async ({ eurCost, status }) => {
    const primary = startMockUpstream("points-margin-primary", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const backup = startMockUpstream("points-margin-backup");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      for (const rate of [
        { id: fallbackFxRateId, base_currency: "EUR", quote_currency: "USD", rate_numerator: "2" },
        {
          id: pointsMarginAnchorId,
          base_currency: "USD",
          quote_currency: "POINTS",
          rate_numerator: "720",
        },
      ]) {
        const created = await internalCall(runtime.internalApp, "POST", "/internal/v1/fx-rates", {
          ...rate,
          rate_denominator: "1",
          effective_from: "2026-01-01T00:00:00.000Z",
        });
        expect([200, 201]).toContain(created.status);
      }
      const fixture = await seedRoutingProperty(
        runtime,
        [
          { upstream: primary, cost: 10, retryPolicy: {} },
          { upstream: backup, cost: eurCost, supplierCurrency: "EUR", retryPolicy: {} },
        ],
        {
          operations: ["chat"],
          mode: "active",
          execution_policy: "route",
          first_content_target_ms: 1_000,
          fallback_margin_policy: { default_mode: "no_loss", currency: "USD" },
        },
        "WEIGHTED",
        "POINTS",
      );
      const response = await fixture.request({}, {});
      const body = await response.text();
      expect(response.status, body).toBe(status);
      expect(primary.calls()).toBe(1);
      expect(backup.calls()).toBe(status === 200 ? 1 : 0);
      if (status === 200) expect(body).toContain("points-margin-backup");
      else expect(JSON.parse(body)).toMatchObject({ error: { code: "margin_guard_blocked" } });
      expect((await runtime.ledger.auditConservation()).ok).toBe(true);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);
