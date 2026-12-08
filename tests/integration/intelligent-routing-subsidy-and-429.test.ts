import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
  tokenPrice,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irsub429", false);

test("symptom: NOT_EXECUTED failure leaks hourly subsidy budget, settled loss overrun is ignored, and failover responses omit x-gateway-failover", async () => {
  let primaryCalls = 0;
  const primary = startMockUpstream("subsidy-primary", () => {
    primaryCalls++;
    if (primaryCalls === 1) {
      return Response.json(
        { error: { code: "rejected_before_generation", message: "not executed" } },
        { status: 503 },
      );
    }
    return Response.json({
      id: "ok-primary",
      object: "chat.completion",
      choices: [
        { index: 0, message: { role: "assistant", content: "primary-ok" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  const backup = startMockUpstream("subsidy-backup");
  const overrunUp = startMockUpstream("subsidy-overrun", () =>
    Response.json({
      id: "ok-overrun",
      object: "chat.completion",
      choices: [
        { index: 0, message: { role: "assistant", content: "long-output" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 1000, total_tokens: 1010 },
    }),
  );
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { model: refundModel, request } = await seedRoutingProperty(runtime, [
      {
        upstream: primary,
        cost: 120,
        retryPolicy: { max_attempts: 1 },
        adapterOverrides: {
          error_rules: [
            {
              path: "error.code",
              equals: "rejected_before_generation",
              when_http_status: [503],
              execution: "NOT_EXECUTED",
              retry_kind: "retryable",
            },
          ],
        },
      },
    ]);
    const enableGuard = await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
      name: refundModel,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 16,
      adaptive_routing: {
        operations: ["chat"],
        mode: "active",
        execution_policy: "protected",
        first_content_target_ms: 5000,
        margin_guard: {
          default_mode: "budgeted_subsidy",
          currency: "USD",
          max_loss_per_request_atoms: "25",
          max_loss_per_hour_atoms: "25",
        },
      },
    });
    expect(enableGuard.status, JSON.stringify(enableGuard.data)).toBe(200);

    const fail1 = await request();
    expect(fail1.status).toBe(502);
    await fail1.text();

    const ok2 = await request();
    expect(ok2.status).toBe(200);
    expect(ok2.headers.get("x-gateway-failover")).toBeNull();
    await ok2.text();

    const blocked3 = await request();
    expect(blocked3.status).toBe(503);
    expect(((await blocked3.json()) as { error: { code: string } }).error.code).toBe(
      "margin_guard_blocked",
    );

    const call = async (method: string, path: string, body?: unknown) => {
      const r = await internalCall(runtime.internalApp, method, path, body);
      expect(r.status, `${method} ${path}: ${JSON.stringify(r.data)}`).toBe(
        path === "/internal/v1/prices" ? 201 : 200,
      );
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `overrun-ba-${tag}`,
      currency: "USD",
    });
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `c-${tag}`,
      amount_atoms: "100000000000",
      kind: "CASH",
    });
    const key = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const sup = await call("PUT", "/internal/v1/upstream-accounts", { name: `overrun-sup-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${sup.id}/recharges`, {
      currency: "USD",
      external_ref: `r-${tag}`,
      amount_atoms: "100000000000",
    });
    const chOverrun = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
      name: `ch-overrun-${tag}`,
      base_url: `${overrunUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chFailPrimary = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
      name: `ch-fo-primary-${tag}`,
      base_url: `${primary.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chFailBackup = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
      name: `ch-fo-backup-${tag}`,
      base_url: `${backup.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const tokenCust = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...tokenPrice("1", "1"),
    });
    const tokenSup = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...tokenPrice("1", "10"),
    });
    const overrunModel = `overrun-model-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: overrunModel,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 2048,
      adaptive_routing: {
        operations: ["chat"],
        mode: "active",
        execution_policy: "protected",
        first_content_target_ms: 5000,
        margin_guard: {
          default_mode: "budgeted_subsidy",
          currency: "USD",
          max_loss_per_request_atoms: "6000",
          max_loss_per_hour_atoms: "8000",
        },
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: overrunModel,
      channel_id: chOverrun.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: tokenCust.id,
      cost_version_id: tokenSup.id,
      priority: 10,
    });

    const overrunRes1 = await runtime.publicApp.fetch(
      new Request("http://gateway.local/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: overrunModel, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    expect(overrunRes1.status).toBe(200);
    await overrunRes1.text();

    await runtime.healthCollector.flush();
    const overrunSummary = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(overrunModel)}`,
    );
    const overrunRow = (overrunSummary.data.channels as Record<string, unknown>[]).find(
      (item) => item.channel_id === chOverrun.id,
    )!;
    expect(overrunRow.subsidy_loss_atoms).toBe("9000");

    const overrunEvents = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/health/channels/events?channel_id=${chOverrun.id}&event_type=SUBSIDY_BUDGET_EXHAUSTED`,
    );
    expect(
      (overrunEvents.data.items as { reason: string }[]).some(
        (ev) => ev.reason === "hourly_subsidy_budget_exhausted_on_settlement",
      ),
    ).toBe(true);

    const overrunRes2 = await runtime.publicApp.fetch(
      new Request("http://gateway.local/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: overrunModel, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    expect(overrunRes2.status).toBe(503);
    expect(((await overrunRes2.json()) as { error: { code: string } }).error.code).toBe(
      "margin_guard_blocked",
    );

    primaryCalls = 0;
    const foModel = `fo-hdr-${tag}`;
    const flatCust = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...flatFee("10"),
    });
    const flatSup = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("5"),
    });
    await call("PUT", "/internal/v1/models", {
      name: foModel,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: foModel,
      channel_id: chFailPrimary.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: flatCust.id,
      cost_version_id: flatSup.id,
      priority: 20,
      retry_policy: { max_attempts: 2 },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: foModel,
      channel_id: chFailBackup.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: flatCust.id,
      cost_version_id: flatSup.id,
      priority: 10,
      retry_policy: { max_attempts: 2 },
    });
    const foRes = await runtime.publicApp.fetch(
      new Request("http://gateway.local/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: foModel, messages: [{ role: "user", content: "hi" }] }),
      }),
    );
    expect(foRes.status).toBe(200);
    expect(foRes.headers.get("x-gateway-failover")).toBe("true");
    expect(foRes.headers.get("x-gateway-channel")).toBe(`ch-fo-backup-${tag}`);
    await foRes.text();
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop(), overrunUp.stop()]);
  }
});

test("built-in OpenAI 429 rate_limit_exceeded triggers in-place cache retry out of the box without manual adapter_overrides", async () => {
  let primaryCalls = 0;
  const primary = startMockUpstream("builtin-429-primary", () => {
    primaryCalls++;
    if (primaryCalls === 1) {
      return Response.json(
        { error: { code: "rate_limit_exceeded", message: "Rate limit reached" } },
        { status: 429, headers: { "retry-after": "0.05" } },
      );
    }
    return Response.json({
      id: "ok-in-place",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "cached-retry-ok" },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 5,
        total_tokens: 105,
        prompt_tokens_details: { cached_tokens: 80 },
      },
    });
  });
  const backup = startMockUpstream("builtin-429-backup");
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await internalCall(runtime.internalApp, method, path, body);
      expect(r.status, `${method} ${path}: ${JSON.stringify(r.data)}`).toBe(
        path === "/internal/v1/prices" ? 201 : 200,
      );
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `c429-ba-${tag}`,
      currency: "USD",
    });
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `c-${tag}`,
      amount_atoms: "100000000",
      kind: "CASH",
    });
    const key = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const sup = await call("PUT", "/internal/v1/upstream-accounts", { name: `c429-sup-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${sup.id}/recharges`, {
      currency: "USD",
      external_ref: `r-${tag}`,
      amount_atoms: "100000000",
    });
    const chPrimary = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
      name: `c429-primary-${tag}`,
      base_url: `${primary.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chBackup = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
      name: `c429-backup-${tag}`,
      base_url: `${backup.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const custPrice = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...tokenPrice("10", "10", "1"),
    });
    const supPrice = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...tokenPrice("5", "5", "1"),
    });
    const model = `c429-model-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chPrimary.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supPrice.id,
      priority: 20,
      retry_policy: {
        max_attempts: 2,
        cache_429_in_place_retry: {
          enabled: true,
          min_input_tokens: 1,
          max_wait_ms: 500,
        },
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supPrice.id,
      priority: 10,
      retry_policy: { max_attempts: 2 },
    });

    const res = await runtime.publicApp.fetch(
      new Request("http://gateway.local/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key.key}`,
          "content-type": "application/json",
          "x-session-id": `sess-builtin-429-${tag}`,
        },
        body: JSON.stringify({
          model,
          prompt_cache_key: `pc-builtin-${tag}`,
          messages: [{ role: "user", content: "long prompt cache content ".repeat(10) }],
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-gateway-failover")).toBeNull();
    expect(res.headers.get("x-gateway-channel")).toBe(`c429-primary-${tag}`);
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]!.message.content).toBe("cached-retry-ok");
    expect(primary.calls()).toBe(2);
    expect(backup.calls()).toBe(0);

    await runtime.healthCollector.flush();
    const summary = await internalCall(
      runtime.internalApp,
      "GET",
      `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(model)}`,
    );
    const primaryRow = (summary.data.channels as Record<string, unknown>[]).find(
      (item) => item.channel_id === chPrimary.id,
    )!;
    expect(primaryRow.in_place_cache_retries).toBe(1);
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});
