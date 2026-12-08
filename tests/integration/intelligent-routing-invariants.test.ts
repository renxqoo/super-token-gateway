import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irinv", false);

test("symptom: ambiguous_retry_max_cost_atoms compares raw atoms across currencies and dispatches an over-budget backup", async () => {
  const stalled = Promise.withResolvers<void>();
  const primary = startMockUpstream("primary-cny", async () => {
    await stalled.promise;
    return Response.json({ error: { message: "late" } }, { status: 503 });
  });
  const expensiveUsd = startMockUpstream("backup-usd-expensive");
  const cheapUsd = startMockUpstream("backup-usd-cheap");
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ attemptTimeoutMs: 5_000 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await internalCall(runtime.internalApp, method, path, body);
      expect(r.status, `${method} ${path}: ${JSON.stringify(r.data)}`).toBe(
        path === "/internal/v1/prices" || path === "/internal/v1/fx-rates" ? 201 : 200,
      );
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    await call("POST", "/internal/v1/fx-rates", {
      base_currency: "USD",
      quote_currency: "CNY",
      rate_numerator: "7",
      rate_denominator: "1",
      effective_from: "2025-01-01T00:00:00.000Z",
    });
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `fx-cap-${tag}`,
      currency: "CNY",
    });
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "CNY",
      external_ref: `c-${tag}`,
      amount_atoms: "1000000",
      kind: "CASH",
    });
    const key = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const supCny = await call("PUT", "/internal/v1/upstream-accounts", { name: `sc-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${supCny.id}/recharges`, {
      currency: "CNY",
      external_ref: `rc-${tag}`,
      amount_atoms: "1000000",
    });
    const supUsd = await call("PUT", "/internal/v1/upstream-accounts", { name: `su-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${supUsd.id}/recharges`, {
      currency: "USD",
      external_ref: `ru-${tag}`,
      amount_atoms: "1000000",
    });

    const chPrimary = await call("PUT", "/internal/v1/channels", {
      account_id: supCny.id,
      kind: "openai",
      name: `cny-primary-${tag}`,
      base_url: `${primary.url}/openai`,
      api_key: "k",
      rpm: 100,
      concurrency: 10,
    });
    const chExpUsd = await call("PUT", "/internal/v1/channels", {
      account_id: supUsd.id,
      kind: "openai",
      name: `usd-expensive-${tag}`,
      base_url: `${expensiveUsd.url}/openai`,
      api_key: "k",
      rpm: 100,
      concurrency: 10,
    });
    const chCheapUsd = await call("PUT", "/internal/v1/channels", {
      account_id: supUsd.id,
      kind: "openai",
      name: `usd-cheap-${tag}`,
      base_url: `${cheapUsd.url}/openai`,
      api_key: "k",
      rpm: 100,
      concurrency: 10,
    });

    const custPrice = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "CNY",
      ...flatFee("100"),
    });
    const primaryCost = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "CNY",
      ...flatFee("20"),
    });
    const expUsdCost = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("10"),
    });
    const cheapUsdCost = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("5"),
    });

    const model = `fx-ambig-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 16,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chPrimary.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: primaryCost.id,
      priority: 30,
      retry_policy: {
        max_attempts: 3,
        attempt_timeout_ms: 1_000,
        retry_on_ambiguous: true,
        ambiguous_retry_max_cost_atoms: "35",
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chExpUsd.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: expUsdCost.id,
      priority: 20,
      retry_policy: { max_attempts: 3 },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chCheapUsd.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: cheapUsdCost.id,
      priority: 10,
      retry_policy: { max_attempts: 3 },
    });

    const res = await runtime.publicApp.fetch(
      new Request("http://gateway.local/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-gateway-channel")).toBe(String(chCheapUsd.name));
    expect(expensiveUsd.calls()).toBe(0);
    expect(cheapUsd.calls()).toBe(1);
  } finally {
    stalled.resolve();
    await runtime.close();
    await Promise.all([primary.stop(), expensiveUsd.stop(), cheapUsd.stop()]);
  }
});

test("symptom: channel_saturated pre-dispatch rejection permanently burns hourly subsidy budget", async () => {
  const primary = startMockUpstream("primary-503", () =>
    Response.json({ error: { message: "down" } }, { status: 503 }),
  );
  const firstInFlight = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  let backupCalls = 0;
  const backup = startMockUpstream("backup-sub", async () => {
    backupCalls++;
    if (backupCalls === 1) {
      firstInFlight.resolve();
      await releaseFirst.promise;
    }
    return Response.json({
      id: `ok-${backupCalls}`,
      object: "chat.completion",
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 100 },
  });
  try {
    await runtime.start();
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await internalCall(runtime.internalApp, method, path, body);
      expect(r.status, JSON.stringify(r.data)).toBe(path === "/internal/v1/prices" ? 201 : 200);
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `sub-sat-${tag}`,
      currency: "USD",
    });
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `c-${tag}`,
      amount_atoms: "1000000",
      kind: "CASH",
    });
    const key = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const sup = await call("PUT", "/internal/v1/upstream-accounts", { name: `s-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${sup.id}/recharges`, {
      currency: "USD",
      external_ref: `r-${tag}`,
      amount_atoms: "1000000",
    });
    const chPrimary = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
      name: `p-${tag}`,
      base_url: `${primary.url}/openai`,
      api_key: "k",
      rpm: 100,
      concurrency: 10,
    });
    const chBackup = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
      name: `b-${tag}`,
      base_url: `${backup.url}/openai`,
      api_key: "k",
      rpm: 100,
      concurrency: 1,
    });
    const custPrice = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...flatFee("100"),
    });
    const supLow = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("80"),
    });
    const supLoss = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("140"),
    });
    const model = `sub-sat-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 16,
      adaptive_routing: {
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 1500,
        margin_guard: {
          default_mode: "budgeted_subsidy",
          currency: "USD",
          max_loss_per_request_atoms: "50",
          max_loss_per_hour_atoms: "90",
        },
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chPrimary.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supLow.id,
      priority: 10,
      retry_policy: { max_attempts: 2 },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supLoss.id,
      priority: 5,
      retry_policy: { max_attempts: 2 },
    });

    const send = () =>
      runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
          body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
        }),
      );

    const firstReq = send();
    await firstInFlight.promise;

    const saturatedRes = await send();
    expect(saturatedRes.status).toBe(429);
    await saturatedRes.text();

    releaseFirst.resolve();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(200);
    await firstRes.text();

    const thirdRes = await send();
    expect(thirdRes.status).toBe(200);
    await thirdRes.text();

    await runtime.healthCollector.flush();
    const summary = await call(
      "GET",
      `/internal/v1/health/channels/summary?window=1h&channel_id=${chBackup.id}`,
    );
    const row = (summary.channels as Record<string, unknown>[]).find(
      (item) => item.channel_id === chBackup.id,
    )!;
    expect((row.failures as Record<string, number>).channel_saturated).toBe(1);
  } finally {
    releaseFirst.resolve();
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});

test("symptom: failed HTTP 200 ping hang or logical error pins sticky affinity to the broken primary", async () => {
  const encoder = new TextEncoder();
  const hang = Promise.withResolvers<void>();
  const primary = startMockUpstream("primary-200-bad", async (req) => {
    const body = (await req.json()) as { stream?: boolean };
    if (body.stream) {
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode(": ping\n\n"));
            await hang.promise;
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return Response.json({ error: { code: "overloaded_200", message: "busy" } }, { status: 200 });
  });
  const backup = startMockUpstream("backup-good", async (req) => {
    const body = (await req.json()) as { stream?: boolean };
    if (body.stream) {
      return new Response(
        'data: {"id":"b","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\n' +
          'data: {"id":"b","object":"chat.completion.chunk","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n' +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return Response.json({
      id: "b",
      object: "chat.completion",
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
    });
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 10 },
  });
  try {
    await runtime.start();
    const { channels, model, request } = await seedRoutingProperty(runtime, [
      {
        upstream: primary,
        cost: 10,
        retryPolicy: { max_attempts: 2, first_content_timeout_ms: 1_000, retry_on_ambiguous: true },
        adapterOverrides: {
          error_rules: [
            {
              path: "error.code",
              equals: "overloaded_200",
              execution: "NOT_EXECUTED",
              retry_kind: "retryable",
            },
          ],
        },
      },
      { upstream: backup, cost: 10, retryPolicy: { max_attempts: 2 } },
    ]);

    const streamRes = await request({ stream: true, prompt_cache_key: "sess-stream-200" });
    expect(streamRes.status).toBe(200);
    await streamRes.text();

    const unaryRes = await request({ stream: false, prompt_cache_key: "sess-unary-200" });
    expect(unaryRes.status).toBe(200);
    await unaryRes.text();

    await runtime.healthCollector.flush();
    const summary = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(model)}`,
    );
    const primaryHealth = (summary.data.channels as Record<string, unknown>[]).find(
      (item) => item.channel_id === channels[0],
    )!;
    expect((primaryHealth.failures as Record<string, number>).logical_stream_error).toBe(1);

    const [routeRow] = await fx.db<
      {
        id: string;
        billing_price_id: string;
        cost_version_id: string;
      }[]
    >`
      SELECT id::text, billing_price_id::text, cost_version_id::text
      FROM public.routes
      WHERE model_name = ${model} AND channel_id = ${channels[0]}::uuid
    `;
    const demote = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
      id: routeRow!.id,
      model_name: model,
      channel_id: channels[0],
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: routeRow!.billing_price_id,
      cost_version_id: routeRow!.cost_version_id,
      priority: 0,
      retry_policy: { max_attempts: 2, first_content_timeout_ms: 1_000, retry_on_ambiguous: true },
    });
    expect(demote.status).toBe(200);

    const primaryCallsBefore = primary.calls();
    const followStream = await request({ stream: true, prompt_cache_key: "sess-stream-200" });
    expect(followStream.status).toBe(200);
    await followStream.text();
    const followUnary = await request({ stream: false, prompt_cache_key: "sess-unary-200" });
    expect(followUnary.status).toBe(200);
    await followUnary.text();
    expect(primary.calls()).toBe(primaryCallsBefore);
  } finally {
    hang.resolve();
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});

test("symptom: connect_error is omitted from health rollups, Anthropic cache_hit_rate omits cache_write_tokens, and circuit/reset accepts unknown channel IDs", async () => {
  const closedServer = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const deadPort = closedServer.port;
  await closedServer.stop(true);
  const backup = startMockUpstream("backup-ok");
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const unknownId = crypto.randomUUID();
    const resetUnknown = await internalCall(
      runtime.internalApp,
      "POST",
      `/internal/v1/channels/${unknownId}/circuit/reset`,
      {},
    );
    expect(resetUnknown.status).toBe(404);
    expect(runtime.router.snapshotChannelById(unknownId)).toBeNull();

    const deadUpstream = {
      url: `http://127.0.0.1:${deadPort}`,
      calls: () => 0,
      stop: async () => {},
    };
    const { channels, model, request } = await seedRoutingProperty(runtime, [
      { upstream: deadUpstream, cost: 10, retryPolicy: { max_attempts: 2 } },
      { upstream: backup, cost: 10, retryPolicy: { max_attempts: 2 } },
    ]);
    const res = await request();
    expect(res.status).toBe(200);
    await res.text();
    await runtime.healthCollector.flush();

    const summary = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(model)}`,
    );
    const deadRow = (summary.data.channels as Record<string, unknown>[]).find(
      (item) => item.channel_id === channels[0],
    )!;
    expect((deadRow.failures as Record<string, number>).connect_error).toBe(1);

    const cacheCh = channels[1]!;
    const anthropicModel = `anthropic-cache-${crypto.randomUUID().slice(0, 6)}`;
    await runtime.healthStore.flushMinuteRollups([
      {
        bucket_minute: new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString(),
        node_id: "anthropic-cache-test",
        channel_id: cacheCh,
        model: anthropicModel,
        attempts_total: 1,
        success_total: 1,
        complete_deliveries: 1,
        connect_failures: 0,
        funding_failures: 0,
        quota_depleted_failures: 0,
        auth_failures: 0,
        rate_limit_failures: 0,
        saturated_failures: 0,
        upstream_5xx_failures: 0,
        logical_stream_failures: 0,
        first_content_timeouts: 0,
        stream_interruptions: 0,
        client_errors: 0,
        client_aborts: 0,
        failover_out_total: 0,
        failover_in_success_total: 0,
        in_place_cache_retries: 0,
        ambiguous_retry_blocked: 0,
        margin_guard_blocked: 0,
        subsidy_loss_atoms: "0",
        ttft_buckets: Array.from({ length: 14 }, () => 0),
        ttft_sum_ms: 0,
        ttft_count: 0,
        output_tokens_total: 100,
        generation_ms_total: 500,
        input_tokens_total: 100,
        cached_input_tokens_total: 1000,
        cache_write_tokens_total: 8900,
      },
    ]);
    const cacheSummary = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/health/channels/summary?window=1h&channel_id=${cacheCh}&model=${encodeURIComponent(anthropicModel)}`,
    );
    const cacheRow = (cacheSummary.data.channels as Record<string, unknown>[]).find(
      (item) => item.channel_id === cacheCh,
    )!;
    expect(Number(cacheRow.cache_hit_rate)).toBeCloseTo(1000 / (100 + 1000 + 8900), 4);
  } finally {
    await runtime.close();
    await backup.stop();
  }
});
