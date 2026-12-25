import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createCompatibilityHarness,
  parseSseEvents,
  type SeededChannel,
  type SeededOrg,
} from "./harness.ts";

let h!: Awaited<ReturnType<typeof createCompatibilityHarness>>;
let org!: SeededOrg;
let poolCh!: SeededChannel;
let primaryCh!: SeededChannel;
let secondaryCh!: SeededChannel;

beforeAll(async () => {
  h = await createCompatibilityHarness("gemini_failover");

  const geminiCh = await h.seedChannel({
    name: "gemini-direct",
    providerPreset: "gemini",
    baseUrlPath: "/gemini",
    priority: 100,
    keys: [{ label: "gem-k1", secret: "sk-gem-compat-key1" }],
  });
  poolCh = await h.seedChannel({
    name: "openai-multi-key-pool",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 100,
    keys: [
      { label: "pool-k1", secret: "sk-pool-key-1", weight: 100 },
      { label: "pool-k2", secret: "sk-pool-key-2", weight: 50 },
    ],
  });
  primaryCh = await h.seedChannel({
    name: "failover-primary-ch",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 200,
    keys: [{ label: "pri-k1", secret: "sk-failover-pri-1" }],
  });
  secondaryCh = await h.seedChannel({
    name: "failover-secondary-ch",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 50,
    keys: [{ label: "sec-k1", secret: "sk-failover-sec-1" }],
  });

  await h.seedModel({
    publicId: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    providerFamily: "google",
    capabilities: ["gemini", "thinking", "tools"],
    contextWindow: 1_000_000,
    maxOutputTokens: 16_384,
    routes: [{ channelId: geminiCh.channelId, upstreamModelId: "gemini-2.5-flash", priority: 100 }],
    supplierRatesUsd: {
      input: "0.30",
      output: "2.50",
      cache_read: "0.075",
      reasoning: "3.50",
    },
    customerRatesUsd: {
      input: "0.50",
      output: "3.00",
      cache_read: "0.10",
      reasoning: "4.00",
    },
  });

  await h.seedModel({
    publicId: "text-embedding-3-small",
    displayName: "Text Embedding 3 Small",
    providerFamily: "openai",
    capabilities: ["embeddings"],
    routes: [
      { channelId: poolCh.channelId, upstreamModelId: "text-embedding-3-small", priority: 100 },
    ],
    supplierRatesUsd: { input: "0.02", output: "0" },
    customerRatesUsd: { input: "0.05", output: "0" },
  });

  await h.seedModel({
    publicId: "gpt-image-1",
    displayName: "GPT Image 1",
    providerFamily: "openai",
    capabilities: ["images"],
    routes: [{ channelId: poolCh.channelId, upstreamModelId: "gpt-image-1", priority: 100 }],
    supplierRatesUsd: { image: "0.04" },
    customerRatesUsd: { image: "0.06" },
  });

  await h.seedModel({
    publicId: "pool-chat-model",
    displayName: "Multi-Key Pool Chat",
    providerFamily: "openai",
    capabilities: ["chat"],
    routes: [{ channelId: poolCh.channelId, upstreamModelId: "pool-chat-model", priority: 100 }],
    supplierRatesUsd: { input: "1.00", output: "4.00" },
    customerRatesUsd: { input: "2.00", output: "8.00" },
  });

  await h.seedModel({
    publicId: "ha-failover-model",
    displayName: "HA Dual-Channel Chat",
    providerFamily: "openai",
    capabilities: ["chat"],
    routes: [
      { channelId: primaryCh.channelId, upstreamModelId: "ha-failover-model", priority: 200 },
      { channelId: secondaryCh.channelId, upstreamModelId: "ha-failover-model", priority: 50 },
    ],
    supplierRatesUsd: { input: "2.00", output: "8.00" },
    customerRatesUsd: { input: "3.00", output: "12.00" },
  });

  await h.reloadCatalog();
  org = await h.seedOrg({ currency: "USD", topupAtoms: 100_000_000_000n });
});

beforeEach(() => {
  h.resetMock();
  for (const kId of [...poolCh.keyIds, ...primaryCh.keyIds, ...secondaryCh.keyIds]) {
    h.gateway.deps.router.recordKeySuccess(kId);
  }
});

afterAll(async () => {
  await h.assertConserved();
  await h.stop();
});

describe("D4. Gemini, multimodal endpoints, and lossless failover / anti-free-riding matrix", () => {
  test("1. Gemini unary generateContent returns candidates and usageMetadata with exact PG settlement", async () => {
    h.mock.scenarios.set("gemini-2.5-flash", {
      promptTokensOverride: 1000,
      cacheReadTokens: 300,
      outputTokens: 400,
      reasoningTokensOverride: 200,
      output: "Gemini unary answer.",
    });

    const res = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:generateContent",
      {
        contents: [{ role: "user", parts: [{ text: "Explain Gemini usage metadata." }] }],
      },
      { auth: { kind: "x-goog-api-key", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      candidates: { content: { parts: { text?: string }[] }; finishReason: string }[];
      usageMetadata: {
        promptTokenCount: number;
        candidatesTokenCount: number;
        cachedContentTokenCount: number;
        thoughtsTokenCount: number;
      };
    };
    expect(body.candidates[0]?.content.parts[0]?.text).toBe("Gemini unary answer.");
    expect(body.candidates[0]?.finishReason).toBe("STOP");
    expect(body.usageMetadata.promptTokenCount).toBe(1000);
    expect(body.usageMetadata.candidatesTokenCount).toBe(400);
    expect(body.usageMetadata.cachedContentTokenCount).toBe(300);
    expect(body.usageMetadata.thoughtsTokenCount).toBe(200);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.operation).toBe("gemini");
    expect(BigInt(charge.input_tokens)).toBe(700n);
    expect(BigInt(charge.cache_read_tokens)).toBe(300n);
    expect(BigInt(charge.output_tokens)).toBe(600n);
    expect(BigInt(charge.reasoning_tokens)).toBe(200n);

    const expectedCustomer = 700n * 500n + 300n * 100n + 400n * 3_000n + 200n * 4_000n;
    const expectedSupplier = 700n * 300n + 300n * 75n + 400n * 2_500n + 200n * 3_500n;
    expect(BigInt(charge.customer_cost_atoms)).toBe(expectedCustomer);
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(expectedSupplier);
  });

  test("2. Gemini streaming streamGenerateContent?alt=sse emits SSE chunks and settles final usageMetadata", async () => {
    h.mock.scenarios.set("gemini-2.5-flash", {
      promptTokensOverride: 800,
      cacheReadTokens: 200,
      outputTokens: 300,
      reasoningTokensOverride: 100,
      repeat: 3,
      output: "gem-",
    });

    const res = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
      {
        contents: [{ role: "user", parts: [{ text: "Stream Gemini response." }] }],
      },
      { auth: { kind: "x-goog-api-key", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());
    expect(events.length).toBeGreaterThanOrEqual(4);

    const text = events
      .flatMap((e) => {
        const cands = e.json?.candidates as
          { content?: { parts?: { text?: string }[] } }[] | undefined;
        return (cands?.[0]?.content?.parts ?? []).map((p) => p.text ?? "");
      })
      .join("");
    expect(text).toBe("gem-gem-gem-");

    const lastMeta = events.at(-1)?.json?.usageMetadata as {
      promptTokenCount: number;
      candidatesTokenCount: number;
      thoughtsTokenCount: number;
    };
    expect(lastMeta.promptTokenCount).toBe(800);
    expect(lastMeta.candidatesTokenCount).toBe(300);
    expect(lastMeta.thoughtsTokenCount).toBe(100);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.input_tokens)).toBe(600n);
    expect(BigInt(charge.cache_read_tokens)).toBe(200n);
    expect(BigInt(charge.output_tokens)).toBe(400n);
    expect(BigInt(charge.reasoning_tokens)).toBe(100n);
  });

  test("3. Gemini countTokens forwards payload to upstream and returns { totalTokens } with 0 billing charges", async () => {
    const countOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const balBefore = await h.getWalletCashAtoms(countOrg.orgId);

    const res = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:countTokens",
      {
        contents: [{ role: "user", parts: [{ text: "Count Gemini tokens accurately." }] }],
      },
      { auth: { kind: "x-goog-api-key", key: countOrg.rawKey } },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { totalTokens: number };
    expect(json.totalTokens).toBeGreaterThan(0);
    expect(h.mock.stats.countTokensRequests).toBe(1);
    expect(h.mock.stats.lastRequestHeaders?.["x-goog-api-key"]).toBe("sk-gem-compat-key1");
    expect(await h.countChargesForOrg(countOrg.orgId)).toBe(0);
    expect(await h.getWalletCashAtoms(countOrg.orgId)).toBe(balBefore);
    await h.assertNoLeakedHolds(countOrg.orgId);
  });

  test("4. Gemini tool calling emits functionCall and completes multi-turn functionResponse round-trip", async () => {
    h.mock.scenarios.set("gemini-2.5-flash", {
      weatherAgent: true,
      promptTokensOverride: 400,
      cacheReadTokens: 0,
      outputTokens: 90,
      reasoningTokensOverride: 0,
      output: "Gemini confirms 北京 is 17°C.",
    });

    const tools = [
      {
        functionDeclarations: [
          {
            name: "weather",
            description: "Get city weather",
            parameters: { type: "OBJECT", properties: { city: { type: "STRING" } } },
          },
        ],
      },
    ];

    const t1Res = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:generateContent",
      {
        tools,
        contents: [{ role: "user", parts: [{ text: "Weather in 北京?" }] }],
      },
      { auth: { kind: "x-goog-api-key", key: org.rawKey } },
    );
    expect(t1Res.status).toBe(200);
    const t1 = (await t1Res.json()) as {
      candidates: {
        content: { parts: { functionCall?: { id?: string; name: string; args: unknown } }[] };
      }[];
    };
    const fnCall = t1.candidates[0]?.content.parts[0]?.functionCall;
    expect(fnCall?.name).toBe("weather");
    expect(fnCall?.args).toEqual({ city: "北京" });

    const t2Res = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:generateContent",
      {
        tools,
        contents: [
          { role: "user", parts: [{ text: "Weather in 北京?" }] },
          { role: "model", parts: [{ functionCall: fnCall }] },
          {
            role: "user",
            parts: [
              {
                functionResponse: {
                  id: fnCall!.id,
                  name: "weather",
                  response: { result: { city: "北京", temperature_c: 17 } },
                },
              },
            ],
          },
        ],
      },
      { auth: { kind: "x-goog-api-key", key: org.rawKey } },
    );
    expect(t2Res.status).toBe(200);
    const t2ReqId = t2Res.headers.get("x-request-id")!;
    const t2 = (await t2Res.json()) as {
      candidates: { content: { parts: { text?: string }[] } }[];
    };
    expect(t2.candidates[0]?.content.parts[0]?.text).toBe("Gemini confirms 北京 is 17°C.");
    const charge = await h.waitForChargeByRequestId(t2ReqId);
    expect(charge.status).toBe("SETTLED");
  });

  test("5. Gemini accepts both x-goog-api-key header and ?key= query parameter authentication", async () => {
    h.mock.scenarios.set("gemini-2.5-flash", { output: "Native auth ok." });

    const headerRes = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:generateContent",
      { contents: [{ role: "user", parts: [{ text: "via header" }] }] },
      { auth: { kind: "x-goog-api-key", key: org.rawKey } },
    );
    expect(headerRes.status).toBe(200);

    const queryRes = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:generateContent",
      { contents: [{ role: "user", parts: [{ text: "via query" }] }] },
      { auth: { kind: "query", key: org.rawKey } },
    );
    expect(queryRes.status).toBe(200);

    const queryCountRes = await h.postJson(
      "/v1beta/models/gemini-2.5-flash:countTokens",
      { contents: [{ role: "user", parts: [{ text: "count via query" }] }] },
      { auth: { kind: "query", key: org.rawKey } },
    );
    expect(queryCountRes.status).toBe(200);
    expect(((await queryCountRes.json()) as { totalTokens: number }).totalTokens).toBeGreaterThan(
      0,
    );
  });

  test("6. Embeddings POST /v1/embeddings returns vector list and settles exact token cost in usage_charges", async () => {
    h.mock.scenarios.set("text-embedding-3-small", { promptTokensOverride: 2000 });

    const res = await h.postJson(
      "/v1/embeddings",
      {
        model: "text-embedding-3-small",
        input: "Super Token Gateway v6 embedding vector test.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      object: string;
      data: { object: string; index: number; embedding: number[] }[];
      usage: { prompt_tokens: number; total_tokens: number };
    };
    expect(body.object).toBe("list");
    expect(body.data[0]?.object).toBe("embedding");
    expect(body.data[0]?.embedding).toEqual([0.25, -0.5, 0.75]);
    expect(body.usage.prompt_tokens).toBe(2000);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.operation).toBe("embeddings");
    expect(BigInt(charge.input_tokens)).toBe(2000n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(2000n * 50n);
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(2000n * 20n);
  });

  test("7. Image generation POST /v1/images/generations returns image artifacts and settles media_units cost in usage_charges", async () => {
    const res = await h.postJson(
      "/v1/images/generations",
      {
        model: "gpt-image-1",
        prompt: "Minimalist geometric gateway architecture diagram",
        n: 2,
        size: "1024x1024",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as { data: { b64_json: string }[] };
    expect(body.data).toHaveLength(2);
    expect(body.data[0]?.b64_json).toBeTruthy();

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.operation).toBe("images");
    expect(BigInt(charge.media_units)).toBe(2n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(2n * 60_000_000n);
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(2n * 40_000_000n);
  });

  test("8. Pre-first-byte 429 on Channel Key #1 cools key #1 and fails over losslessly to healthy Key #2 on the same channel", async () => {
    h.mock.keyScenarios.set("sk-pool-key-1", {
      status: 429,
      retryAfterSeconds: 60,
      errorCode: "rate_limit_exceeded",
      errorMessage: "Key 1 rate limited",
    });
    h.mock.scenarios.set("pool-chat-model", { output: "Served by healthy pool key 2." });

    for (const seq of [1, 2, 3]) {
      const res = await h.postJson(
        "/v1/chat/completions",
        { model: "pool-chat-model", messages: [{ role: "user", content: `pool req ${seq}` }] },
        { auth: { kind: "bearer", key: org.rawKey } },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { choices: { message: { content: string } }[] };
      expect(body.choices[0]?.message.content).toBe("Served by healthy pool key 2.");
    }

    expect(h.mock.stats.requestsByKey["sk-pool-key-1"]).toBe(1);
    expect(h.mock.stats.requestsByKey["sk-pool-key-2"]).toBe(3);
  });

  test("9. Pre-first-byte 503 on primary Channel #1 fails over losslessly to secondary Channel #2 (unary)", async () => {
    h.mock.keyScenarios.set("sk-failover-pri-1", {
      status: 503,
      errorCode: "service_unavailable",
      errorMessage: "Primary channel overloaded",
    });
    h.mock.scenarios.set("ha-failover-model", {
      promptTokensOverride: 300,
      cacheReadTokens: 0,
      outputTokens: 100,
      reasoningTokensOverride: 0,
      output: "Lossless unary failover to secondary.",
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      { model: "ha-failover-model", messages: [{ role: "user", content: "unary failover" }] },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-gateway-channel")).toBe("failover-secondary-ch");
    const reqId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]?.message.content).toBe("Lossless unary failover to secondary.");
    expect(h.mock.stats.requestsByKey["sk-failover-pri-1"]).toBe(1);
    expect(h.mock.stats.requestsByKey["sk-failover-sec-1"]).toBe(1);

    const charge = await h.waitForChargeByRequestId(reqId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.channel_id).toBe(secondaryCh.channelId);
  });

  test("10. Streaming pre-first-byte 503 on primary Channel #1 fails over losslessly to secondary Channel #2 with complete SSE stream", async () => {
    h.mock.keyScenarios.set("sk-failover-pri-1", {
      status: 503,
      errorCode: "service_unavailable",
      errorMessage: "Primary stream endpoint down",
    });
    h.mock.scenarios.set("ha-failover-model", {
      promptTokensOverride: 250,
      cacheReadTokens: 0,
      outputTokens: 120,
      reasoningTokensOverride: 0,
      repeat: 3,
      output: "sec-",
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      {
        model: "ha-failover-model",
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: "user", content: "stream failover" }],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-gateway-channel")).toBe("failover-secondary-ch");
    const reqId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());
    expect(events.at(-1)?.data).toBe("[DONE]");
    const text = events
      .map(
        (e) =>
          (e.json?.choices as { delta?: { content?: string } }[] | undefined)?.[0]?.delta
            ?.content ?? "",
      )
      .join("");
    expect(text).toBe("sec-sec-sec-");
    expect(h.mock.stats.requestsByKey["sk-failover-pri-1"]).toBe(1);
    expect(h.mock.stats.requestsByKey["sk-failover-sec-1"]).toBe(1);

    const charge = await h.waitForChargeByRequestId(reqId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.channel_id).toBe(secondaryCh.channelId);
  });

  test("11. Post-first-byte client disconnect mid-stream does not retry upstream and settles delivered tokens to PG independently", async () => {
    const discOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    h.mock.scenarios.set("ha-failover-model", {
      chunkDelayMs: 45,
      chunkBytes: 18,
      output:
        "Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar",
    });

    const ac = new AbortController();
    const res = await h.postJson(
      "/v1/chat/completions",
      {
        model: "ha-failover-model",
        stream: true,
        messages: [{ role: "user", content: "disconnect mid stream" }],
      },
      { auth: { kind: "bearer", key: discOrg.rawKey }, signal: ac.signal },
    );
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seenText = "";
    try {
      while (!seenText.includes("Alpha")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        seenText += decoder.decode(chunk.value, { stream: true });
      }
      ac.abort();
      await reader.cancel().catch(() => undefined);
    } catch {}

    const charge = await h.waitForLatestSettledCharge(discOrg.orgId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.error_code).toBe("client_aborted");
    expect(BigInt(charge.output_tokens)).toBeGreaterThan(0n);
    expect(BigInt(charge.customer_cost_atoms)).toBeGreaterThan(0n);
    expect(h.mock.stats.requestsByKey["sk-failover-pri-1"]).toBe(1);
    expect(h.mock.stats.requestsByKey["sk-failover-sec-1"] ?? 0).toBe(0);
    await h.assertNoLeakedHolds(discOrg.orgId);
  });

  test("12. Post-first-byte upstream stream truncation never retries secondary channel, settles delivered tokens with 0 leaked holds, and preserves I1-I6 === 0", async () => {
    const truncOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    h.mock.scenarios.set("ha-failover-model", {
      chunkDelayMs: 20,
      chunkBytes: 32,
      truncate: true,
      repeat: 5,
      output: "Delivered segment before mid-stream cut. ",
    });

    const res = await h.postJson(
      "/v1/chat/completions",
      {
        model: "ha-failover-model",
        stream: true,
        messages: [{ role: "user", content: "upstream truncates after first byte" }],
      },
      { auth: { kind: "bearer", key: truncOrg.rawKey } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-gateway-channel")).toBe("failover-primary-ch");

    const rawSse = await res.text();
    expect(rawSse).toContain("Delivered segment before mid-stream cut.");
    expect(rawSse).not.toContain("data: [DONE]");
    expect(rawSse).toContain("event: error");

    expect(h.mock.stats.requestsByKey["sk-failover-pri-1"]).toBe(1);
    expect(h.mock.stats.requestsByKey["sk-failover-sec-1"] ?? 0).toBe(0);

    const charge = await h.waitForLatestSettledCharge(truncOrg.orgId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.output_tokens)).toBeGreaterThan(0n);
    expect(BigInt(charge.customer_cost_atoms)).toBeGreaterThan(0n);

    await h.assertNoLeakedHolds(truncOrg.orgId);
    await h.assertConserved();
  });
});
