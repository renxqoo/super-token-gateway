import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  startMockUpstream,
  tokenPrice,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_retry_budget");
const CACHE_429_NOT_EXECUTED_FIXTURE = {
  path: "error.code",
  equals: "rejected_before_generation",
  when_http_status: [429],
  execution: "NOT_EXECUTED",
  retry_kind: "rate_limit",
};

async function seedRoutingProperty(
  runtime: ReturnType<typeof createGatewayRuntime>,
  routes: {
    upstream: ReturnType<typeof startMockUpstream>;
    cost: number;
    supplierPricing?: ReturnType<typeof tokenPrice>;
    retryPolicy: Record<string, unknown>;
    adapterOverrides?: Record<string, unknown>;
  }[],
) {
  const model = "retry-budget-" + crypto.randomUUID();
  const admin = async (path: string, body: unknown, method = "PUT") => {
    const result = await internalCall(runtime.internalApp, method, "/internal/v1" + path, body);
    expect(result.status, JSON.stringify(result.data)).toBe(path === "/prices" ? 201 : 200);
    return result.data;
  };
  const customer = await admin("/billing-accounts", { name: model, currency: "USD" });
  await admin(
    "/wallets/" + customer.id + "/credits",
    {
      currency: "USD",
      external_ref: model,
      amount_atoms: "1000000000",
      kind: "CASH",
    },
    "POST",
  );
  const key = await admin("/api-keys", { billing_account_id: customer.id, name: "retry-budget" });
  const account = await admin("/upstream-accounts", { name: model });
  await admin(
    "/upstream-accounts/" + account.id + "/recharges",
    {
      currency: "USD",
      external_ref: model,
      amount_atoms: "1000000000",
    },
    "POST",
  );
  const price = await admin(
    "/prices",
    { currency: "USD", side: "CUSTOMER", ...flatFee("100") },
    "POST",
  );
  await admin("/models", { name: model, operations: ["chat"], max_output_tokens: 16 });
  for (const [i, route] of routes.entries()) {
    const channel = await admin("/channels", {
      account_id: account.id,
      kind: "openai",
      name: model + "-" + i,
      base_url: route.upstream.url + "/openai",
      api_key: "fixture",
      rpm: 100,
      concurrency: 10,
    });
    const supplier = await admin(
      "/prices",
      {
        currency: "USD",
        side: "SUPPLIER",
        ...(route.supplierPricing ?? flatFee(String(route.cost))),
      },
      "POST",
    );
    await admin("/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: "m",
      operations: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supplier.id,
      priority: routes.length - i,
      retry_policy: route.retryPolicy,
      ...(route.adapterOverrides ? { adapter_overrides: route.adapterOverrides } : {}),
    });
  }
  return {
    model,
    request: (fields: Record<string, unknown>, headers: Record<string, string>) =>
      runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: "Bearer " + key.key,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "hello" }],
            ...fields,
          }),
        }),
      ),
  };
}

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
      operations: ["chat"],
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
