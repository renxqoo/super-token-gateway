import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createCompatibilityHarness,
  parseSseEvents,
  type SeededChannel,
  type SeededOrg,
} from "./harness.ts";

let h!: Awaited<ReturnType<typeof createCompatibilityHarness>>;
let org!: SeededOrg;
let floorCh!: SeededChannel;
let nitroCh!: SeededChannel;
let ordChA!: SeededChannel;
let ordChB!: SeededChannel;
let ordChC!: SeededChannel;
let zdrCh!: SeededChannel;
let stdCh!: SeededChannel;

beforeAll(async () => {
  h = await createCompatibilityHarness("cursor_chat");

  const mainCh = await h.seedChannel({
    name: "openai-chat-main",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 100,
    keys: [{ label: "main-k1", secret: "sk-chat-main-key1" }],
  });
  const backupModelCh = await h.seedChannel({
    name: "openai-chat-fallback",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 100,
    keys: [{ label: "fb-k1", secret: "sk-chat-fallback-key1" }],
  });
  floorCh = await h.seedChannel({
    name: "cheap-floor-ch",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    costMultiplierBps: 5_000,
    priority: 50,
    keys: [{ label: "floor-k1", secret: "sk-chat-floor-key1" }],
  });
  nitroCh = await h.seedChannel({
    name: "nitro-fast-ch",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    costMultiplierBps: 15_000,
    priority: 50,
    keys: [{ label: "nitro-k1", secret: "sk-chat-nitro-key1" }],
  });
  ordChA = await h.seedChannel({
    name: "order-ch-a",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 10,
    keys: [{ label: "ord-a", secret: "sk-chat-ord-a" }],
  });
  ordChB = await h.seedChannel({
    name: "order-ch-b",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 20,
    keys: [{ label: "ord-b", secret: "sk-chat-ord-b" }],
  });
  ordChC = await h.seedChannel({
    name: "order-ch-c",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 300,
    keys: [{ label: "ord-c", secret: "sk-chat-ord-c" }],
  });
  zdrCh = await h.seedChannel({
    name: "zdr-compliant-ch",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    routingPolicy: { zdr: true, data_collection: "deny" },
    priority: 10,
    keys: [{ label: "zdr-k1", secret: "sk-chat-zdr-key1" }],
  });
  stdCh = await h.seedChannel({
    name: "non-zdr-std-ch",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    routingPolicy: { zdr: false, data_collection: "allow" },
    priority: 200,
    keys: [{ label: "std-k1", secret: "sk-chat-std-key1" }],
  });
  const antCh = await h.seedChannel({
    name: "anthropic-chat-bridge",
    providerPreset: "anthropic",
    baseUrlPath: "/anthropic",
    priority: 100,
    keys: [{ label: "ant-k1", secret: "sk-chat-ant-key1" }],
  });

  await h.seedModel({
    publicId: "cursor-gpt-4o",
    displayName: "Cursor GPT-4o",
    providerFamily: "openai",
    capabilities: ["chat", "tools"],
    routes: [{ channelId: mainCh.channelId, upstreamModelId: "cursor-gpt-4o", priority: 100 }],
    supplierRatesUsd: { input: "2.50", output: "10.00", cache_read: "1.25" },
    customerRatesUsd: { input: "3.00", output: "12.00", cache_read: "1.50" },
  });

  await h.seedModel({
    publicId: "cursor-fallback-mini",
    displayName: "Cursor Fallback Mini",
    providerFamily: "openai",
    capabilities: ["chat", "tools"],
    routes: [
      {
        channelId: backupModelCh.channelId,
        upstreamModelId: "cursor-fallback-mini",
        priority: 100,
      },
    ],
    supplierRatesUsd: { input: "0.50", output: "2.00", cache_read: "0.25" },
    customerRatesUsd: { input: "1.00", output: "4.00", cache_read: "0.50" },
  });

  await h.seedModel({
    publicId: "routed-chat",
    displayName: "Multi-Strategy Routed Chat",
    providerFamily: "openai",
    capabilities: ["chat"],
    routes: [
      { channelId: floorCh.channelId, upstreamModelId: "routed-chat", priority: 50 },
      { channelId: nitroCh.channelId, upstreamModelId: "routed-chat", priority: 50 },
    ],
    supplierRatesUsd: { input: "2.00", output: "8.00" },
    customerRatesUsd: { input: "3.00", output: "12.00" },
  });

  await h.seedModel({
    publicId: "ordered-chat",
    displayName: "Ordered Channel Chat",
    providerFamily: "openai",
    capabilities: ["chat"],
    routes: [
      { channelId: ordChA.channelId, upstreamModelId: "ordered-chat", priority: 10 },
      { channelId: ordChB.channelId, upstreamModelId: "ordered-chat", priority: 20 },
      { channelId: ordChC.channelId, upstreamModelId: "ordered-chat", priority: 300 },
    ],
    supplierRatesUsd: { input: "2.00", output: "8.00" },
    customerRatesUsd: { input: "3.00", output: "12.00" },
  });

  await h.seedModel({
    publicId: "zdr-mixed-chat",
    displayName: "ZDR Mixed Chat",
    providerFamily: "openai",
    capabilities: ["chat"],
    routes: [
      { channelId: stdCh.channelId, upstreamModelId: "zdr-mixed-chat", priority: 200 },
      { channelId: zdrCh.channelId, upstreamModelId: "zdr-mixed-chat", priority: 10 },
    ],
    supplierRatesUsd: { input: "2.00", output: "8.00" },
    customerRatesUsd: { input: "3.00", output: "12.00" },
  });

  await h.seedModel({
    publicId: "non-zdr-only-chat",
    displayName: "Non-ZDR Only Chat",
    providerFamily: "openai",
    capabilities: ["chat"],
    routes: [{ channelId: stdCh.channelId, upstreamModelId: "non-zdr-only-chat", priority: 200 }],
    supplierRatesUsd: { input: "2.00", output: "8.00" },
    customerRatesUsd: { input: "3.00", output: "12.00" },
  });

  await h.seedModel({
    publicId: "chat-via-anthropic",
    displayName: "Chat bridged to Anthropic",
    providerFamily: "anthropic",
    capabilities: ["chat", "messages", "tools"],
    routes: [
      { channelId: antCh.channelId, upstreamModelId: "claude-chat-upstream", priority: 100 },
    ],
    supplierRatesUsd: { input: "3.00", output: "15.00", cache_read: "0.30" },
    customerRatesUsd: { input: "4.00", output: "20.00", cache_read: "0.40" },
  });

  await h.reloadCatalog();
  org = await h.seedOrg({ currency: "USD", topupAtoms: 100_000_000_000n });
});

beforeEach(() => {
  h.resetMock();
});

afterAll(async () => {
  await h.assertConserved();
  await h.stop();
});

describe("D3. Cursor / Cline / OpenAI Chat compatibility matrix", () => {
  test("1. /v1/chat/completions unary settles exact prompt, cached, and completion tokens into PG", async () => {
    h.mock.scenarios.set("cursor-gpt-4o", {
      promptTokensOverride: 1400,
      cacheReadTokens: 400,
      outputTokens: 300,
      reasoningTokensOverride: 0,
      output: "Unary reply for Cursor.",
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      {
        model: "cursor-gpt-4o",
        messages: [{ role: "user", content: "Summarize diff." }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      object: string;
      model: string;
      choices: { message: { role: string; content: string }; finish_reason: string }[];
      usage: {
        prompt_tokens: number;
        completion_tokens: number;
        prompt_tokens_details: { cached_tokens: number };
      };
    };
    expect(body.object).toBe("chat.completion");
    expect(body.choices[0]?.message.content).toBe("Unary reply for Cursor.");
    expect(body.choices[0]?.finish_reason).toBe("stop");
    expect(body.usage.prompt_tokens).toBe(1400);
    expect(body.usage.completion_tokens).toBe(300);
    expect(body.usage.prompt_tokens_details.cached_tokens).toBe(400);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.input_tokens)).toBe(1000n);
    expect(BigInt(charge.cache_read_tokens)).toBe(400n);
    expect(BigInt(charge.output_tokens)).toBe(300n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(
      1000n * 3_000n + 400n * 1_500n + 300n * 12_000n,
    );
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(
      1000n * 2_500n + 400n * 1_250n + 300n * 10_000n,
    );
  });

  test("2. /v1/chat/completions streaming with stream_options.include_usage delivers text chunks, final usage chunk before [DONE], and exact PG settlement", async () => {
    h.mock.scenarios.set("cursor-gpt-4o", {
      promptTokensOverride: 900,
      cacheReadTokens: 300,
      outputTokens: 250,
      reasoningTokensOverride: 0,
      repeat: 3,
      output: "tok ",
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      {
        model: "cursor-gpt-4o",
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: "user", content: "Stream with usage." }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());

    expect(events.at(-1)?.data).toBe("[DONE]");
    const usageEvent = events.at(-2);
    expect(usageEvent?.json?.choices).toEqual([]);
    expect(usageEvent?.json?.usage).toMatchObject({
      prompt_tokens: 900,
      completion_tokens: 250,
      prompt_tokens_details: { cached_tokens: 300 },
    });

    const assembled = events
      .filter((e) => e.json && Array.isArray(e.json.choices) && e.json.choices.length > 0)
      .map((e) => {
        const choice = (e.json!.choices as { delta?: { content?: string } }[])[0];
        return choice?.delta?.content ?? "";
      })
      .join("");
    expect(assembled).toBe("tok tok tok ");

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.input_tokens)).toBe(600n);
    expect(BigInt(charge.cache_read_tokens)).toBe(300n);
    expect(BigInt(charge.output_tokens)).toBe(250n);
  });

  test("3. Multi-tool call streaming keeps strict index 0 and index 1 alignment and assembles valid JSON per tool", async () => {
    h.mock.scenarios.set("cursor-gpt-4o", {
      promptTokensOverride: 500,
      cacheReadTokens: 0,
      outputTokens: 160,
      reasoningTokensOverride: 0,
      parallelTools: [
        {
          id: "call_read_0",
          name: "read_file",
          deltas: ['{"path":', '"apps/gateway/src/routing.ts",', '"start_line":1}'],
        },
        {
          id: "call_grep_1",
          name: "grep_search",
          deltas: ['{"query":', '"data_collection",', '"dir":"apps/gateway"}'],
        },
      ],
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      {
        model: "cursor-gpt-4o",
        stream: true,
        stream_options: { include_usage: true },
        tools: [
          {
            type: "function",
            function: {
              name: "read_file",
              parameters: { type: "object", properties: { path: { type: "string" } } },
            },
          },
          {
            type: "function",
            function: {
              name: "grep_search",
              parameters: { type: "object", properties: { query: { type: "string" } } },
            },
          },
        ],
        messages: [{ role: "user", content: "Run both tools in parallel." }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());
    expect(events.at(-1)?.data).toBe("[DONE]");

    const assembled = new Map<number, { id?: string; name: string; args: string }>();
    let sawFinishToolCalls = false;
    for (const evt of events) {
      const choices = evt.json?.choices as
        | {
            finish_reason?: string | null;
            delta?: {
              tool_calls?: {
                index: number;
                id?: string;
                function?: { name?: string; arguments?: string };
              }[];
            };
          }[]
        | undefined;
      if (!choices?.[0]) continue;
      if (choices[0].finish_reason === "tool_calls") sawFinishToolCalls = true;
      for (const tc of choices[0].delta?.tool_calls ?? []) {
        const entry = assembled.get(tc.index) ?? { name: "", args: "" };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name += tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        assembled.set(tc.index, entry);
      }
    }

    expect(sawFinishToolCalls).toBe(true);
    expect([...assembled.keys()].sort()).toEqual([0, 1]);
    expect(assembled.get(0)?.id).toBe("call_read_0");
    expect(assembled.get(0)?.name).toBe("read_file");
    expect(JSON.parse(assembled.get(0)!.args)).toEqual({
      path: "apps/gateway/src/routing.ts",
      start_line: 1,
    });
    expect(assembled.get(1)?.id).toBe("call_grep_1");
    expect(assembled.get(1)?.name).toBe("grep_search");
    expect(JSON.parse(assembled.get(1)!.args)).toEqual({
      query: "data_collection",
      dir: "apps/gateway",
    });

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
  });

  test("4. Upstream 400 context_length_exceeded preserved verbatim as HTTP 400 with 0 charge and 0 leaked holds", async () => {
    const errOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const balBefore = await h.getWalletCashAtoms(errOrg.orgId);

    h.mock.scenarios.set("cursor-gpt-4o", {
      status: 400,
      errorCode: "context_length_exceeded",
      errorMessage: "This model's maximum context length is 128000 tokens.",
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      { model: "cursor-gpt-4o", messages: [{ role: "user", content: "too long" }] },
      { auth: { kind: "bearer", key: errOrg.rawKey } },
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("context_length_exceeded");
    expect(body.error.message).toBe("This model's maximum context length is 128000 tokens.");

    expect(await h.countChargesForOrg(errOrg.orgId)).toBe(0);
    expect(await h.getWalletCashAtoms(errOrg.orgId)).toBe(balBefore);
    await h.assertNoLeakedHolds(errOrg.orgId);
  });

  test("5. Upstream 422 invalid schema error preserved verbatim as HTTP 422 with 0 charge and 0 leaked holds", async () => {
    const errOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const balBefore = await h.getWalletCashAtoms(errOrg.orgId);

    h.mock.scenarios.set("cursor-gpt-4o", {
      status: 422,
      errorCode: "unprocessable_entity",
      errorMessage: "Invalid JSON schema: additionalProperties must be false",
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      { model: "cursor-gpt-4o", messages: [{ role: "user", content: "bad schema" }] },
      { auth: { kind: "bearer", key: errOrg.rawKey } },
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("unprocessable_entity");
    expect(body.error.message).toContain("additionalProperties must be false");

    expect(await h.countChargesForOrg(errOrg.orgId)).toBe(0);
    expect(await h.getWalletCashAtoms(errOrg.orgId)).toBe(balBefore);
    await h.assertNoLeakedHolds(errOrg.orgId);
  });

  test("6. OpenRouter models: [primaryModel, fallbackModel] falls back cleanly on pre-first-byte 503 and 429", async () => {
    h.mock.scenarios.set("cursor-fallback-mini", {
      promptTokensOverride: 400,
      cacheReadTokens: 0,
      outputTokens: 100,
      reasoningTokensOverride: 0,
      output: "Recovered via fallback model.",
    });

    for (const faultStatus of [503, 429] as const) {
      h.mock.scenarios.set("cursor-gpt-4o", {
        status: faultStatus,
        errorCode: faultStatus === 429 ? "rate_limit_exceeded" : "service_unavailable",
        errorMessage: `Primary returned ${faultStatus}`,
      });

      const res = await h.postJson(
        "/v1/chat/completions",
        {
          model: "cursor-gpt-4o",
          models: ["cursor-gpt-4o", "cursor-fallback-mini"],
          messages: [{ role: "user", content: `Fallback test ${faultStatus}` }],
        },
        { auth: { kind: "bearer", key: org.rawKey } },
      );
      expect(res.status).toBe(200);
      const reqId = res.headers.get("x-request-id")!;
      const body = (await res.json()) as {
        model: string;
        choices: { message: { content: string } }[];
      };
      expect(body.model).toBe("cursor-fallback-mini");
      expect(body.choices[0]?.message.content).toBe("Recovered via fallback model.");

      const charge = await h.waitForChargeByRequestId(reqId);
      expect(BigInt(charge.customer_cost_atoms)).toBe(400n * 1_000n + 100n * 4_000n);
    }
    h.gateway.deps.router.recordKeySuccess(
      h.gateway.deps.snapshotStore
        .get()
        .routesByModelId.get(
          h.gateway.deps.snapshotStore.get().modelsByPublicId.get("cursor-gpt-4o")!.id,
        )![0]!.channel.keys[0]!.id,
    );
  });

  test("7. OpenRouter :floor (cost) and :nitro (throughput) suffixes select expected channels and strip suffix upstream", async () => {
    h.gateway.deps.router.recordChannelSuccess(floorCh.channelId, 380, 40, 1000);
    h.gateway.deps.router.recordChannelSuccess(nitroCh.channelId, 55, 450, 1000);
    h.mock.keyScenarios.set("sk-chat-floor-key1", {
      headerDelayMs: 90,
      outputTokens: 5,
      output: "Routed via cheap slow floor channel.",
    });
    h.mock.keyScenarios.set("sk-chat-nitro-key1", {
      outputTokens: 200,
      output: "Routed via fast nitro channel.",
    });

    const floorRes = await h.postJson(
      "/v1/chat/completions",
      {
        model: "routed-chat:floor",
        messages: [{ role: "user", content: "Use cheapest provider." }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(floorRes.status).toBe(200);
    expect(floorRes.headers.get("x-gateway-channel")).toBe("cheap-floor-ch");
    expect(h.mock.stats.lastRequestBody?.model).toBe("routed-chat");

    const nitroRes = await h.postJson(
      "/v1/chat/completions",
      {
        model: "routed-chat:nitro",
        messages: [{ role: "user", content: "Use highest throughput provider." }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(nitroRes.status).toBe(200);
    expect(nitroRes.headers.get("x-gateway-channel")).toBe("nitro-fast-ch");
    expect(h.mock.stats.lastRequestBody?.model).toBe("routed-chat");
  });

  test("8. OpenRouter provider.order with allow_fallbacks: false honors exact order and never routes to unlisted channelC", async () => {
    h.mock.keyScenarios.set("sk-chat-ord-a", {
      status: 503,
      errorCode: "service_unavailable",
      errorMessage: "ch-a down",
    });
    h.mock.scenarios.set("ordered-chat", { output: "Served by ch-b" });

    const okRes = await h.postJson(
      "/v1/chat/completions",
      {
        model: "ordered-chat",
        provider: { order: ["order-ch-a", "order-ch-b"], allow_fallbacks: false },
        messages: [{ role: "user", content: "Try A then B only." }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("x-gateway-channel")).toBe("order-ch-b");
    expect(h.mock.stats.requestsByKey["sk-chat-ord-a"]).toBe(1);
    expect(h.mock.stats.requestsByKey["sk-chat-ord-b"]).toBe(1);
    expect(h.mock.stats.requestsByKey["sk-chat-ord-c"] ?? 0).toBe(0);

    const errOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    h.mock.keyScenarios.set("sk-chat-ord-b", {
      status: 503,
      errorCode: "service_unavailable",
      errorMessage: "ch-b down",
    });

    const failRes = await h.postJson(
      "/v1/chat/completions",
      {
        model: "ordered-chat",
        provider: { order: ["order-ch-a", "order-ch-b"], allow_fallbacks: false },
        messages: [{ role: "user", content: "Both A and B down, never hit C." }],
      },
      { auth: { kind: "bearer", key: errOrg.rawKey } },
    );
    expect(failRes.status).toBe(503);
    expect(h.mock.stats.requestsByKey["sk-chat-ord-c"] ?? 0).toBe(0);
    expect(await h.countChargesForOrg(errOrg.orgId)).toBe(0);
    await h.assertNoLeakedHolds(errOrg.orgId);

    for (const kId of [...ordChA.keyIds, ...ordChB.keyIds, ...ordChC.keyIds]) {
      h.gateway.deps.router.recordKeySuccess(kId);
    }
  });

  test("9. OpenRouter provider.data_collection: deny and zdr: true route strictly to ZDR channel and reject with 404 when only non-ZDR channels exist", async () => {
    h.mock.scenarios.set("zdr-mixed-chat", { output: "ZDR safe output" });

    for (const provider of [{ data_collection: "deny" }, { zdr: true }]) {
      const res = await h.postJson(
        "/v1/chat/completions",
        {
          model: "zdr-mixed-chat",
          provider,
          messages: [{ role: "user", content: "Confidential prompt." }],
        },
        { auth: { kind: "bearer", key: org.rawKey } },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("x-gateway-channel")).toBe("zdr-compliant-ch");
    }
    expect(h.mock.stats.requestsByKey["sk-chat-std-key1"] ?? 0).toBe(0);

    const rejectOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const reqsBefore = h.mock.stats.requests;
    for (const provider of [{ data_collection: "deny" }, { zdr: true }]) {
      const res = await h.postJson(
        "/v1/chat/completions",
        {
          model: "non-zdr-only-chat",
          provider,
          messages: [{ role: "user", content: "Must reject non-ZDR." }],
        },
        { auth: { kind: "bearer", key: rejectOrg.rawKey } },
      );
      expect(res.status).toBe(404);
      const errBody = (await res.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe("no_matching_provider");
    }
    expect(h.mock.stats.requests).toBe(reqsBefore);
    expect(await h.countChargesForOrg(rejectOrg.orgId)).toBe(0);
    await h.assertNoLeakedHolds(rejectOrg.orgId);
  });

  test("10. Cross-protocol /v1/chat/completions routed to Anthropic Messages upstream streams tool calls and usage accurately", async () => {
    h.mock.scenarios.set("claude-chat-upstream", {
      tools: true,
      inputTokensOverride: 400,
      cacheReadTokens: 100,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 120,
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      {
        model: "chat-via-anthropic",
        stream: true,
        stream_options: { include_usage: true },
        tools: [
          {
            type: "function",
            function: {
              name: "weather",
              description: "Fetch weather",
              parameters: { type: "object", properties: { city: { type: "string" } } },
            },
          },
        ],
        messages: [{ role: "user", content: "Call weather tool via Anthropic." }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());
    expect(events.at(-1)?.data).toBe("[DONE]");

    let toolId = "";
    let toolName = "";
    let toolArgs = "";
    let sawToolFinish = false;
    let usageObj: Record<string, unknown> | undefined;

    for (const evt of events) {
      if (!evt.json) continue;
      if (evt.json.usage && Array.isArray(evt.json.choices) && evt.json.choices.length === 0) {
        usageObj = evt.json.usage as Record<string, unknown>;
      }
      const choice = (
        evt.json.choices as
          | {
              finish_reason?: string | null;
              delta?: {
                tool_calls?: {
                  index: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }[];
              };
            }[]
          | undefined
      )?.[0];
      if (!choice) continue;
      if (choice.finish_reason === "tool_calls") sawToolFinish = true;
      for (const tc of choice.delta?.tool_calls ?? []) {
        expect(tc.index).toBe(0);
        if (tc.id) toolId = tc.id;
        if (tc.function?.name) toolName += tc.function.name;
        if (tc.function?.arguments) toolArgs += tc.function.arguments;
      }
    }

    expect(sawToolFinish).toBe(true);
    expect(toolId).toBeTruthy();
    expect(toolName).toBe("weather");
    expect(JSON.parse(toolArgs)).toEqual({ city: "北京" });
    expect(usageObj).toMatchObject({ prompt_tokens: 500, completion_tokens: 120 });

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.input_tokens)).toBe(400n);
    expect(BigInt(charge.cache_read_tokens)).toBe(100n);
    expect(BigInt(charge.output_tokens)).toBe(120n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(400n * 4_000n + 100n * 400n + 120n * 20_000n);
  });

  test("11. max_tokens budget clamping triggers under tight API key spend_limit_atoms and under tight org balance", async () => {
    const spendLimitedOrg = await h.seedOrg({
      currency: "USD",
      topupAtoms: 50_000_000_000n,
      spendLimitAtoms: 1_500_000n,
      spendLimitWindow: "DAILY",
    });
    h.mock.scenarios.set("cursor-gpt-4o", {
      promptTokensOverride: 80,
      cacheReadTokens: 0,
      outputTokens: 50,
      reasoningTokensOverride: 0,
      output: "Clamped by key spend limit.",
    });

    const keyClampRes = await h.postJson(
      "/v1/chat/completions",
      {
        model: "cursor-gpt-4o",
        max_tokens: 4000,
        messages: [{ role: "user", content: "short prompt" }],
      },
      { auth: { kind: "bearer", key: spendLimitedOrg.rawKey } },
    );
    expect(keyClampRes.status).toBe(200);
    const keyClampReqId = keyClampRes.headers.get("x-request-id")!;
    const upstreamKeyMax = Number(h.mock.stats.lastRequestBody?.max_tokens ?? 0);
    expect(upstreamKeyMax).toBeGreaterThanOrEqual(16);
    expect(upstreamKeyMax).toBeLessThan(4000);
    const keyCharge = await h.waitForChargeByRequestId(keyClampReqId);
    expect(BigInt(keyCharge.customer_cost_atoms)).toBeLessThanOrEqual(1_500_000n);

    const lowBalanceOrg = await h.seedOrg({ currency: "USD", topupAtoms: 1_500_000n });
    const balClampRes = await h.postJson(
      "/v1/chat/completions",
      {
        model: "cursor-gpt-4o",
        max_tokens: 4000,
        messages: [{ role: "user", content: "short prompt" }],
      },
      { auth: { kind: "bearer", key: lowBalanceOrg.rawKey } },
    );
    expect(balClampRes.status).toBe(200);
    const balClampReqId = balClampRes.headers.get("x-request-id")!;
    const upstreamBalMax = Number(h.mock.stats.lastRequestBody?.max_tokens ?? 0);
    expect(upstreamBalMax).toBeGreaterThanOrEqual(16);
    expect(upstreamBalMax).toBeLessThan(4000);
    const balCharge = await h.waitForChargeByRequestId(balClampReqId);
    expect(BigInt(balCharge.customer_cost_atoms)).toBeLessThanOrEqual(1_500_000n);

    await h.assertNoLeakedHolds(spendLimitedOrg.orgId);
    await h.assertNoLeakedHolds(lowBalanceOrg.orgId);
    await h.assertConserved();
  });
});
