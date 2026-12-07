import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
  tokenPrice,
  waitUntil,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irfg", false);

test("streaming ping-only stall failover, UNKNOWN dual-threshold gating, margin guard with subsidy budget alerts, and high-cache short-429 in-place retry", async () => {
  const stalledPingUp = startMockUpstream("stalled-ping", () => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode("event: ping\ndata: {}\n\n"));
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  const backupStreamUp = startMockUpstream("backup-stream");
  const hangUp = startMockUpstream("hang-up", async () => {
    await Bun.sleep(600);
    return Response.json({
      id: "late",
      object: "chat.completion",
      model: "m",
      choices: [
        { index: 0, message: { role: "assistant", content: "too-late" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  const fail503Up = startMockUpstream("fail-503", () =>
    Response.json({ error: { message: "down" } }, { status: 503 }),
  );
  const expensiveBackupUp = startMockUpstream("expensive-backup");
  const short429Up = startMockUpstream("short-429", (_req, callNum) => {
    if (callNum === 1) {
      return Response.json(
        { error: { message: "rate limited" } },
        { status: 429, headers: { "retry-after": "1" } },
      );
    }
    return Response.json({
      id: "x",
      object: "chat.completion",
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "in-place-cache-ok" },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 5,
        total_tokens: 25,
        prompt_tokens_details: { cached_tokens: 15 },
      },
    });
  });

  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ attemptTimeoutMs: 3000, defaultFirstContentTimeoutMs: 3000 }),
    db: fx.db,
    wasmExecutor: null,
  });

  try {
    await runtime.start();
    const call = async (m: string, p: string, b?: unknown) => {
      const r = await internalCall(runtime.internalApp, m, p, b);
      expect(r.status, JSON.stringify(r.data)).toBe(p === "/internal/v1/prices" ? 201 : 200);
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `adv-${tag}`,
      currency: "USD",
    });
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `c-${tag}`,
      amount_atoms: "1000000000",
      kind: "CASH",
    });
    const key = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const sup = await call("PUT", "/internal/v1/upstream-accounts", { name: `sup-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${sup.id}/recharges`, {
      currency: "USD",
      external_ref: `r-${tag}`,
      amount_atoms: "1000000000",
    });

    const mkChannel = (name: string, url: string, routing_policy?: Record<string, unknown>) =>
      call("PUT", "/internal/v1/channels", {
        account_id: sup.id,
        kind: "openai",
        name: `${name}-${tag}`,
        base_url: `${url}/openai`,
        api_key: "k",
        rpm: 1000,
        concurrency: 100,
        ...(routing_policy ? { routing_policy } : {}),
      });

    const chPing = await mkChannel("ping", stalledPingUp.url, {
      timeouts: { first_content_timeout_ms: 1000 },
    });
    const chBackup = await mkChannel("backup", backupStreamUp.url);
    const chHang = await mkChannel("hang", hangUp.url);
    const chFail503 = await mkChannel("fail503", fail503Up.url);
    const chExpensive = await mkChannel("expensive", expensiveBackupUp.url);
    const chShort429 = await mkChannel("short429", short429Up.url);

    const custFlat10 = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...flatFee("10"),
    });
    const supFlat5 = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("5"),
    });
    const supFlat20 = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("20"),
    });
    const custTok = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...tokenPrice("2", "2", "1"),
    });
    const supTok = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...tokenPrice("1", "1", "1"),
    });

    const postChat = (model: string, body: Record<string, unknown>) =>
      runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
          body: JSON.stringify({ model, ...body }),
        }),
      );

    const streamModel = `stream-ping-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: streamModel,
      operations: ["chat"],
      routing_strategy: "ROUND_ROBIN",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: streamModel,
      channel_id: chPing.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custFlat10.id,
      cost_version_id: supFlat5.id,
      priority: 10,
      retry_policy: { first_content_timeout_ms: 1000, retry_on_ambiguous: true },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: streamModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custFlat10.id,
      cost_version_id: supFlat5.id,
      priority: 5,
    });

    const streamRes = await postChat(streamModel, {
      stream: true,
      messages: [{ role: "user", content: "ping test" }],
    });
    expect(streamRes.status).toBe(200);
    const sseText = await streamRes.text();
    expect(sseText).toContain("backup-stream");
    expect(sseText).toContain("[DONE]");

    const ambModel = `amb-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: ambModel,
      operations: ["chat"],
      routing_strategy: "ROUND_ROBIN",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: ambModel,
      channel_id: chHang.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custTok.id,
      cost_version_id: supTok.id,
      priority: 10,
      retry_policy: {
        attempt_timeout_ms: 150,
        retry_on_ambiguous: true,
        ambiguous_retry_max_input_tokens: 40,
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: ambModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custTok.id,
      cost_version_id: supTok.id,
      priority: 5,
    });

    const backupBeforeAmb = backupStreamUp.calls();
    expect(
      (await postChat(ambModel, { messages: [{ role: "user", content: "short" }] })).status,
    ).toBe(200);
    expect(backupStreamUp.calls()).toBe(backupBeforeAmb + 1);

    const backupBeforeBigAmb = backupStreamUp.calls();
    expect(
      (await postChat(ambModel, { messages: [{ role: "user", content: "word ".repeat(300) }] }))
        .status,
    ).toBe(504);
    expect(backupStreamUp.calls()).toBe(backupBeforeBigAmb);

    const marginModel = `margin-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: marginModel,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 64,
      adaptive_routing: {
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 2000,
        fallback_margin_policy: { default_mode: "no_loss" },
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: marginModel,
      channel_id: chFail503.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custFlat10.id,
      cost_version_id: supFlat5.id,
      priority: 10,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: marginModel,
      channel_id: chExpensive.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custFlat10.id,
      cost_version_id: supFlat20.id,
      priority: 5,
    });

    expect(
      (await postChat(marginModel, { messages: [{ role: "user", content: "check no loss" }] }))
        .status,
    ).toBe(503);
    expect(expensiveBackupUp.calls()).toBe(0);

    await call("PUT", "/internal/v1/models", {
      name: marginModel,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 64,
      adaptive_routing: {
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 2000,
        fallback_margin_policy: {
          default_mode: "budgeted_subsidy",
          max_loss_per_request_atoms: "15",
          max_loss_per_hour_atoms: "20",
        },
      },
    });
    await call("POST", `/internal/v1/channels/${chFail503.id}/circuit/reset`, {});

    expect(
      (await postChat(marginModel, { messages: [{ role: "user", content: "s1" }] })).status,
    ).toBe(200);
    await call("POST", `/internal/v1/channels/${chFail503.id}/circuit/reset`, {});
    expect(
      (await postChat(marginModel, { messages: [{ role: "user", content: "s2" }] })).status,
    ).toBe(200);
    await call("POST", `/internal/v1/channels/${chFail503.id}/circuit/reset`, {});
    expect(
      (await postChat(marginModel, { messages: [{ role: "user", content: "s3" }] })).status,
    ).toBe(503);
    expect(expensiveBackupUp.calls()).toBe(2);

    await runtime.healthCollector.flush();
    const marginEvents = await call(
      "GET",
      `/internal/v1/health/channels/events?channel_id=${chExpensive.id}`,
    );
    const marginEventTypes = (marginEvents.items as { event_type: string }[]).map(
      (e) => e.event_type,
    );
    expect(marginEventTypes).toContain("SUBSIDY_BUDGET_WARN");
    expect(marginEventTypes).toContain("SUBSIDY_BUDGET_EXHAUSTED");

    const cacheModel = `cache429-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: cacheModel,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: cacheModel,
      channel_id: chShort429.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custTok.id,
      cost_version_id: supTok.id,
      priority: 10,
      retry_policy: { total_first_content_budget_ms: 10_000 },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: cacheModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custTok.id,
      cost_version_id: supTok.id,
      priority: 5,
    });

    const backupBeforeCache429 = backupStreamUp.calls();
    const cacheRes = await postChat(cacheModel, {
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
    });
    expect(cacheRes.status).toBe(200);
    expect(
      ((await cacheRes.json()) as { choices: { message: { content: string } }[] }).choices[0]!
        .message.content,
    ).toBe("in-place-cache-ok");
    expect(short429Up.calls()).toBe(2);
    expect(backupStreamUp.calls()).toBe(backupBeforeCache429);

    await runtime.healthCollector.flush();
    const cacheSummary = await call(
      "GET",
      `/internal/v1/health/channels/summary?window=1h&channel_id=${chShort429.id}`,
    );
    const cacheRow = (cacheSummary.channels as Record<string, unknown>[])[0]!;
    expect(cacheRow.in_place_cache_retries).toBeGreaterThanOrEqual(1);
  } finally {
    await runtime.close();
    await Promise.all([
      stalledPingUp.stop(),
      backupStreamUp.stop(),
      hangUp.stop(),
      fail503Up.stop(),
      expensiveBackupUp.stop(),
      short429Up.stop(),
    ]);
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
  "the configured %i ms total first content budget applies under the legacy outer deadline",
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
      config: fx.makeConfig({
        defaultTotalFirstContentBudgetMs: budget,
        firstByteTimeoutMs: 1_800_000,
      }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [{ upstream: source, cost: 2 }]);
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
  const completion = (content: string) =>
    Response.json({
      id: content,
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 9, total_tokens: 109 },
    });
  const primary = startMockUpstream("primary", (_request, calls) =>
    calls === 1
      ? Response.json({ error: { message: "not authorized" } }, { status: 401 })
      : completion("primary recovered"),
  );
  const backup = startMockUpstream("backup", (_request, calls) =>
    calls === 1
      ? Response.json(
          { error: { message: "rate limited" } },
          {
            status: 429,
            headers: { "retry-after": "1" },
          },
        )
      : completion("subsidized backup"),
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
        retryPolicy: { cache_429_in_place_retry: { min_input_tokens: 0 } },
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
          fallback_margin_policy: {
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
