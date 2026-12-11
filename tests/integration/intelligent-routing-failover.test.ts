import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  startMockUpstream,
  tokenPrice,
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
      const r = await internalCall(runtime.internalApp, m, p, b, runtime.db);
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
        adapter_version_id: builtinAdapterVersionId("openai"),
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
      operation_allowlist: ["chat"],
      billing_price_id: custFlat10.id,
      cost_version_id: supFlat5.id,
      priority: 10,
      retry_policy: { first_content_timeout_ms: 1000, retry_on_ambiguous: true },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: streamModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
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
      operation_allowlist: ["chat"],
      billing_price_id: custTok.id,
      cost_version_id: supTok.id,
      priority: 10,
      retry_policy: {
        first_content_timeout_ms: 150,
        retry_on_ambiguous: true,
        ambiguous_retry_max_input_tokens: 40,
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: ambModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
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
      operation_allowlist: ["chat"],
      billing_price_id: custFlat10.id,
      cost_version_id: supFlat5.id,
      priority: 10,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: marginModel,
      channel_id: chExpensive.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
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
      operation_allowlist: ["chat"],
      billing_price_id: custTok.id,
      cost_version_id: supTok.id,
      priority: 10,
      retry_policy: { total_first_content_budget_ms: 10_000 },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: cacheModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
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
