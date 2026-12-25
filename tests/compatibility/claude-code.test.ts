import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createCompatibilityHarness, parseSseEvents, type SeededOrg } from "./harness.ts";

let h!: Awaited<ReturnType<typeof createCompatibilityHarness>>;
let org!: SeededOrg;

function postMessages(
  body: Record<string, unknown>,
  opts?: {
    path?: string;
    key?: string;
    authKind?: "x-api-key" | "bearer";
    headers?: Record<string, string>;
  },
) {
  return h.postJson(opts?.path ?? "/v1/messages", body, {
    auth: { kind: opts?.authKind ?? "x-api-key", key: opts?.key ?? org.rawKey },
    headers: { "anthropic-version": "2023-06-01", ...opts?.headers },
  });
}

beforeAll(async () => {
  h = await createCompatibilityHarness("claude_code");

  const antCh = await h.seedChannel({
    name: "anthropic-direct",
    providerPreset: "anthropic",
    baseUrlPath: "/anthropic",
    priority: 100,
    keys: [{ label: "ant-k1", secret: "sk-ant-compat-key1" }],
  });
  const oaiCh = await h.seedChannel({
    name: "openai-bridge",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 100,
    keys: [{ label: "oai-k1", secret: "sk-oai-compat-key1" }],
  });

  await h.seedModel({
    publicId: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    providerFamily: "anthropic",
    capabilities: ["messages", "thinking", "tools"],
    contextWindow: 200_000,
    maxOutputTokens: 16_384,
    routes: [{ channelId: antCh.channelId, upstreamModelId: "claude-sonnet-4-6", priority: 100 }],
    supplierRatesUsd: {
      input: "3.00",
      output: "15.00",
      cache_read: "0.30",
      cache_write_5m: "3.75",
      cache_write_1h: "6.00",
    },
    customerRatesUsd: {
      input: "4.00",
      output: "20.00",
      cache_read: "0.40",
      cache_write_5m: "5.00",
      cache_write_1h: "8.00",
    },
  });

  await h.seedModel({
    publicId: "claude-via-openai",
    displayName: "Claude Cross-Protocol via OpenAI",
    providerFamily: "openai",
    capabilities: ["chat", "messages", "tools"],
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    routes: [{ channelId: oaiCh.channelId, upstreamModelId: "gpt-4o-compat", priority: 100 }],
    supplierRatesUsd: { input: "2.50", output: "10.00", cache_read: "1.25" },
    customerRatesUsd: { input: "3.00", output: "12.00", cache_read: "1.50" },
  });

  await h.reloadCatalog();
  org = await h.seedOrg({ currency: "USD", topupAtoms: 100_000_000_000n });
});

beforeEach(() => {
  h.resetMock();
});

afterAll(async () => {
  if (!h) return;
  await h.assertConserved();
  await h.stop();
});

describe("D1. Claude Code (Anthropic Messages) compatibility matrix", () => {
  test("1. /v1/messages unary request with x-api-key and anthropic-version returns authentic envelope and exact PG settlement", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", {
      inputTokensOverride: 1000,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 250,
      output: "Unary reply from Claude Code gateway.",
    });

    const res = await postMessages({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      messages: [{ role: "user", content: "Explain conservation invariants briefly." }],
    });
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      type: string;
      role: string;
      model: string;
      stop_reason: string;
      content: { type: string; text?: string }[];
      usage: { input_tokens: number; output_tokens: number };
    };
    expect(body.type).toBe("message");
    expect(body.role).toBe("assistant");
    expect(body.model).toBe("claude-sonnet-4-6");
    expect(body.stop_reason).toBe("end_turn");
    expect(body.content).toEqual([{ type: "text", text: "Unary reply from Claude Code gateway." }]);
    expect(body.usage.input_tokens).toBe(1000);
    expect(body.usage.output_tokens).toBe(250);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.operation).toBe("messages");
    expect(BigInt(charge.input_tokens)).toBe(1000n);
    expect(BigInt(charge.output_tokens)).toBe(250n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(1000n * 4_000n + 250n * 20_000n);
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(1000n * 3_000n + 250n * 15_000n);
    await h.assertNoLeakedHolds(org.orgId);
  });

  test("2. /v1/messages streaming emits complete SSE lifecycle in exact order with text assembly and settlement", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", {
      inputTokensOverride: 800,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 300,
      repeat: 3,
      output: "chunk-",
    });

    const res = await postMessages({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      stream: true,
      messages: [{ role: "user", content: "Stream three chunks." }],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());
    const types = events.map((e) => e.event);

    expect(types[0]).toBe("message_start");
    expect(types[1]).toBe("content_block_start");
    expect(types.filter((t) => t === "content_block_delta")).toHaveLength(3);
    expect(types.at(-3)).toBe("content_block_stop");
    expect(types.at(-2)).toBe("message_delta");
    expect(types.at(-1)).toBe("message_stop");

    const assembled = events
      .filter((e) => e.event === "content_block_delta")
      .map((e) => String((e.json?.delta as { text?: string } | undefined)?.text ?? ""))
      .join("");
    expect(assembled).toBe("chunk-chunk-chunk-");

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.input_tokens)).toBe(800n);
    expect(BigInt(charge.output_tokens)).toBe(300n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(800n * 4_000n + 300n * 20_000n);
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(800n * 3_000n + 300n * 15_000n);
    await h.assertNoLeakedHolds(org.orgId);
  });

  test("3. Prompt Caching ephemeral_5m settles exact 4-tier pricing (input, output, cache_read, cache_write_5m)", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", {
      inputTokensOverride: 1200,
      cacheReadTokens: 5000,
      cacheWrite5mTokens: 2000,
      cacheWrite1hTokens: 0,
      outputTokens: 600,
      output: "Cached 5m response",
    });

    const res = await postMessages(
      {
        model: "claude-sonnet-4-6",
        max_tokens: 1024,
        system: [
          {
            type: "text",
            text: "Repository guidelines for Claude Code.",
            cache_control: { type: "ephemeral" },
          },
        ],
        messages: [{ role: "user", content: "Inspect routing.ts" }],
      },
      { headers: { "anthropic-beta": "prompt-caching-2024-07-31" } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      usage: {
        cache_read_input_tokens: number;
        cache_creation: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number };
      };
    };
    expect(body.usage.cache_read_input_tokens).toBe(5000);
    expect(body.usage.cache_creation.ephemeral_5m_input_tokens).toBe(2000);
    expect(body.usage.cache_creation.ephemeral_1h_input_tokens).toBe(0);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(BigInt(charge.input_tokens)).toBe(1200n);
    expect(BigInt(charge.cache_read_tokens)).toBe(5000n);
    expect(BigInt(charge.cache_write_5m_tokens)).toBe(2000n);
    expect(BigInt(charge.cache_write_1h_tokens)).toBe(0n);
    expect(BigInt(charge.output_tokens)).toBe(600n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(
      1200n * 4_000n + 5000n * 400n + 2000n * 5_000n + 600n * 20_000n,
    );
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(
      1200n * 3_000n + 5000n * 300n + 2000n * 3_750n + 600n * 15_000n,
    );
  });

  test("4. Prompt Caching 1h meters cache_write_1h_tokens distinctly at 1h rate without collapsing into 5m", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", {
      inputTokensOverride: 500,
      cacheReadTokens: 1000,
      cacheWrite5mTokens: 400,
      cacheWrite1hTokens: 3000,
      outputTokens: 200,
      output: "Cached 1h response",
    });

    const res = await postMessages(
      {
        model: "claude-sonnet-4-6",
        max_tokens: 1024,
        system: [
          {
            type: "text",
            text: "Long-lived architecture specification.",
            cache_control: { type: "ephemeral", ttl: "1h" },
          },
        ],
        messages: [{ role: "user", content: "Verify 1h TTL cache." }],
      },
      { headers: { "anthropic-beta": "extended-cache-ttl-2025-04-11" } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      usage: {
        cache_creation: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number };
      };
    };
    expect(body.usage.cache_creation.ephemeral_5m_input_tokens).toBe(400);
    expect(body.usage.cache_creation.ephemeral_1h_input_tokens).toBe(3000);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(BigInt(charge.cache_write_5m_tokens)).toBe(400n);
    expect(BigInt(charge.cache_write_1h_tokens)).toBe(3000n);

    const expectedCustomer =
      500n * 4_000n + 1000n * 400n + 400n * 5_000n + 3000n * 8_000n + 200n * 20_000n;
    const expectedSupplier =
      500n * 3_000n + 1000n * 300n + 400n * 3_750n + 3000n * 6_000n + 200n * 15_000n;
    const collapsedIfBuggy = 500n * 4_000n + 1000n * 400n + 3400n * 5_000n + 200n * 20_000n;
    expect(BigInt(charge.customer_cost_atoms)).toBe(expectedCustomer);
    expect(BigInt(charge.customer_cost_atoms)).not.toBe(collapsedIfBuggy);
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(expectedSupplier);
  });

  test("5. Extended Thinking unary preserves thinking block and verbatim signature round-trip", async () => {
    const exactSig = "ErUBCkYIBRgCIkC9v6_exact_signature_payload_with_base64+=/998877==";
    h.mock.scenarios.set("claude-sonnet-4-6", {
      inputTokensOverride: 400,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 700,
      extendedThinking: true,
      thinkingText: "First analyze the lock order, then check idempotency keys.",
      thinkingSignature: exactSig,
      output: "Lock wallets in ascending organization_id order.",
    });

    const res = await postMessages({
      model: "claude-sonnet-4-6",
      max_tokens: 4096,
      thinking: { type: "enabled", budget_tokens: 2048 },
      messages: [{ role: "user", content: "How to prevent deadlocks?" }],
    });
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      content: { type: string; thinking?: string; signature?: string; text?: string }[];
    };
    expect(body.content).toEqual([
      {
        type: "thinking",
        thinking: "First analyze the lock order, then check idempotency keys.",
        signature: exactSig,
      },
      { type: "text", text: "Lock wallets in ascending organization_id order." },
    ]);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(BigInt(charge.output_tokens)).toBe(700n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(400n * 4_000n + 700n * 20_000n);
  });

  test("6. Extended Thinking streaming delivers thinking_delta, signature_delta, and redacted_thinking in order", async () => {
    const exactSig = "sig_stream_exact_verbatim_abc123XYZ==";
    const exactRedacted = "EqoBCgIYAhIMencrypted_redacted_thinking_opaque_blob_99";
    h.mock.scenarios.set("claude-sonnet-4-6", {
      inputTokensOverride: 600,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 900,
      extendedThinking: true,
      thinkingText: "Step 1: inspect SSE parser. Step 2: verify signature delta.",
      thinkingSignature: exactSig,
      redactedThinkingData: exactRedacted,
      output: "All thinking frames preserved.",
    });

    const res = await postMessages(
      {
        model: "claude-sonnet-4-6",
        max_tokens: 4096,
        stream: true,
        thinking: { type: "enabled", budget_tokens: 1024 },
        messages: [{ role: "user", content: "Think and stream with redacted block." }],
      },
      { headers: { "anthropic-beta": "interleaved-thinking-2025-05-14" } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());

    const findIdx = (evtName: string, field: "content_block" | "delta", blockType: string) =>
      events.findIndex(
        (e) =>
          e.event === evtName &&
          (e.json?.[field] as { type?: string } | undefined)?.type === blockType,
      );
    const thinkingStartIdx = findIdx("content_block_start", "content_block", "thinking");
    const thinkingDeltaIdx = findIdx("content_block_delta", "delta", "thinking_delta");
    const sigDeltaIdx = findIdx("content_block_delta", "delta", "signature_delta");
    const redactedStartIdx = findIdx("content_block_start", "content_block", "redacted_thinking");
    const textStartIdx = findIdx("content_block_start", "content_block", "text");

    expect(thinkingStartIdx).toBeGreaterThan(0);
    expect(thinkingDeltaIdx).toBeGreaterThan(thinkingStartIdx);
    expect(sigDeltaIdx).toBeGreaterThan(thinkingDeltaIdx);
    expect(redactedStartIdx).toBeGreaterThan(sigDeltaIdx);
    expect(textStartIdx).toBeGreaterThan(redactedStartIdx);
    expect((events[sigDeltaIdx]?.json?.delta as { signature?: string })?.signature).toBe(exactSig);
    expect((events[redactedStartIdx]?.json?.content_block as { data?: string })?.data).toBe(
      exactRedacted,
    );

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(BigInt(charge.input_tokens)).toBe(600n);
    expect(BigInt(charge.output_tokens)).toBe(900n);
    expect(BigInt(charge.customer_cost_atoms)).toBe(600n * 4_000n + 900n * 20_000n);
  });

  test("7. Tool Use unary emits structured tool_use input and completes multi-turn tool_result round-trip", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", {
      weatherAgent: true,
      inputTokensOverride: 300,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 120,
      output: "The current temperature in 北京 is 17°C.",
    });

    const weatherTool = {
      name: "weather",
      description: "Get weather for a city",
      input_schema: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
      },
    };

    const turn1Res = await postMessages({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      tools: [weatherTool],
      messages: [{ role: "user", content: "What is the weather in 北京?" }],
    });
    expect(turn1Res.status).toBe(200);
    const turn1 = (await turn1Res.json()) as {
      stop_reason: string;
      content: { type: string; id?: string; name?: string; input?: Record<string, unknown> }[];
    };
    expect(turn1.stop_reason).toBe("tool_use");
    const toolBlock = turn1.content.find((b) => b.type === "tool_use");
    expect(toolBlock?.name).toBe("weather");
    expect(toolBlock?.input).toEqual({ city: "北京" });

    const turn2Res = await postMessages({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      tools: [weatherTool],
      messages: [
        { role: "user", content: "What is the weather in 北京?" },
        { role: "assistant", content: [toolBlock] },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: toolBlock!.id,
              content: JSON.stringify({ city: "北京", temperature_c: 17 }),
            },
          ],
        },
      ],
    });
    expect(turn2Res.status).toBe(200);
    const turn2ReqId = turn2Res.headers.get("x-request-id")!;
    const turn2 = (await turn2Res.json()) as {
      stop_reason: string;
      content: { type: string; text?: string }[];
    };
    expect(turn2.stop_reason).toBe("end_turn");
    expect(turn2.content[0]?.text).toBe("The current temperature in 北京 is 17°C.");
    expect((await h.waitForChargeByRequestId(turn2ReqId)).status).toBe("SETTLED");
  });

  test("8. Tool Use streaming delivers content_block_start -> input_json_delta chunks -> content_block_stop -> message_delta(tool_use) -> message_stop", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", {
      tools: true,
      inputTokensOverride: 250,
      cacheReadTokens: 0,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 90,
    });

    const res = await postMessages({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      stream: true,
      tools: [
        {
          name: "weather",
          description: "Lookup weather",
          input_schema: { type: "object", properties: { city: { type: "string" } } },
        },
      ],
      messages: [{ role: "user", content: "Stream a tool call." }],
    });
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());

    const startEvt = events.find((e) => e.event === "content_block_start");
    expect(startEvt?.json?.content_block).toMatchObject({
      type: "tool_use",
      name: "weather",
      input: {},
    });

    const deltaEvents = events.filter((e) => e.event === "content_block_delta");
    expect(deltaEvents.length).toBeGreaterThanOrEqual(2);
    const rawJson = deltaEvents
      .map((e) => {
        const delta = e.json?.delta as { type?: string; partial_json?: string } | undefined;
        expect(delta?.type).toBe("input_json_delta");
        return delta?.partial_json ?? "";
      })
      .join("");
    expect(JSON.parse(rawJson)).toEqual({ city: "北京" });

    const msgDelta = events.find((e) => e.event === "message_delta");
    expect((msgDelta?.json?.delta as { stop_reason?: string } | undefined)?.stop_reason).toBe(
      "tool_use",
    );
    expect(events.at(-1)?.event).toBe("message_stop");

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.output_tokens)).toBe(90n);
  });

  test("9. /v1/messages/count_tokens forwards payload to upstream and returns { input_tokens } with 0 billing charges", async () => {
    const countOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const balanceBefore = await h.getWalletCashAtoms(countOrg.orgId);

    const res = await postMessages(
      {
        model: "claude-sonnet-4-6",
        system: "You are a helpful coding assistant.",
        messages: [{ role: "user", content: "Count the tokens in this exact Claude Code prompt." }],
      },
      {
        path: "/v1/messages/count_tokens",
        key: countOrg.rawKey,
        headers: { "anthropic-beta": "token-counting-2024-11-01" },
      },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { input_tokens: number }).input_tokens).toBeGreaterThan(0);
    expect(h.mock.stats.countTokensRequests).toBe(1);
    expect(h.mock.stats.lastRequestHeaders?.["anthropic-beta"]).toBe("token-counting-2024-11-01");
    expect(h.mock.stats.lastRequestHeaders?.["x-api-key"]).toBe("sk-ant-compat-key1");
    expect(await h.countChargesForOrg(countOrg.orgId)).toBe(0);
    expect(await h.getWalletCashAtoms(countOrg.orgId)).toBe(balanceBefore);
    await h.assertNoLeakedHolds(countOrg.orgId);
  });

  test("10. anthropic-beta passes supported Claude Code flags through to Anthropic while filtering unsupported flags and hop-by-hop headers", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", { output: "Beta check ok" });

    const res = await postMessages(
      {
        model: "claude-sonnet-4-6",
        max_tokens: 256,
        messages: [{ role: "user", content: "Test beta filtering." }],
      },
      {
        headers: {
          "anthropic-beta":
            "prompt-caching-2024-07-31, unsupported-rogue-beta-2099-01-01, extended-cache-ttl-2025-04-11, interleaved-thinking-2025-05-14, prompt-caching-2024-07-31",
          "x-evil-untrusted": "must-not-leak",
          cookie: "session=secret",
          "x-forwarded-for": "10.0.0.99",
        },
      },
    );
    expect(res.status).toBe(200);

    const upHeaders = h.mock.stats.lastRequestHeaders ?? {};
    expect(upHeaders["anthropic-beta"]).toBe(
      "prompt-caching-2024-07-31,extended-cache-ttl-2025-04-11,interleaved-thinking-2025-05-14",
    );
    expect(upHeaders["anthropic-beta"]).not.toContain("unsupported-rogue-beta-2099-01-01");
    expect(upHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(upHeaders["x-api-key"]).toBe("sk-ant-compat-key1");
    expect(upHeaders["x-evil-untrusted"]).toBeUndefined();
    expect(upHeaders.cookie).toBeUndefined();
    expect(upHeaders["x-forwarded-for"]).toBeUndefined();

    h.mock.scenarios.set("gpt-4o-compat", { output: "Cross-protocol ok" });
    const crossRes = await postMessages(
      {
        model: "claude-via-openai",
        max_tokens: 256,
        messages: [{ role: "user", content: "Ensure anthropic-beta does not leak to OpenAI." }],
      },
      { headers: { "anthropic-beta": "prompt-caching-2024-07-31" } },
    );
    expect(crossRes.status).toBe(200);
    expect(h.mock.stats.lastRequestHeaders?.["anthropic-beta"]).toBeUndefined();
    expect(h.mock.stats.lastRequestHeaders?.authorization).toBe("Bearer sk-oai-compat-key1");
  });

  test("11. Cross-protocol /v1/messages (unary and streaming tool use) routed to OpenAI upstream translates envelopes and settles accurately", async () => {
    h.mock.scenarios.set("gpt-4o-compat", {
      tools: true,
      promptTokensOverride: 500,
      cacheReadTokens: 100,
      outputTokens: 80,
      reasoningTokensOverride: 0,
    });
    const toolDef = {
      name: "weather",
      description: "Fetch weather",
      input_schema: { type: "object", properties: { city: { type: "string" } } },
    };

    const unaryRes = await postMessages({
      model: "claude-via-openai",
      max_tokens: 512,
      tools: [toolDef],
      messages: [{ role: "user", content: "Check weather unary." }],
    });
    expect(unaryRes.status).toBe(200);
    const unaryReqId = unaryRes.headers.get("x-request-id")!;
    const unaryBody = (await unaryRes.json()) as {
      type: string;
      model: string;
      stop_reason: string;
      content: { type: string; name?: string; input?: Record<string, unknown> }[];
      usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number };
    };
    expect(unaryBody.type).toBe("message");
    expect(unaryBody.model).toBe("claude-via-openai");
    expect(unaryBody.stop_reason).toBe("tool_use");
    expect(unaryBody.content).toEqual([
      expect.objectContaining({ type: "tool_use", name: "weather", input: { city: "北京" } }),
    ]);
    expect(unaryBody.usage.input_tokens).toBe(400);
    expect(unaryBody.usage.cache_read_input_tokens).toBe(100);
    expect(unaryBody.usage.output_tokens).toBe(80);

    const unaryCharge = await h.waitForChargeByRequestId(unaryReqId);
    expect(BigInt(unaryCharge.customer_cost_atoms)).toBe(
      400n * 3_000n + 100n * 1_500n + 80n * 12_000n,
    );

    const streamRes = await postMessages({
      model: "claude-via-openai",
      max_tokens: 512,
      stream: true,
      tools: [toolDef],
      messages: [{ role: "user", content: "Check weather stream." }],
    });
    expect(streamRes.status).toBe(200);
    const streamReqId = streamRes.headers.get("x-request-id")!;
    const events = parseSseEvents(await streamRes.text());
    expect(events[0]?.event).toBe("message_start");
    expect(events.at(-1)?.event).toBe("message_stop");

    const toolStart = events.find(
      (e) =>
        e.event === "content_block_start" &&
        (e.json?.content_block as { type?: string } | undefined)?.type === "tool_use",
    );
    expect(toolStart?.json?.content_block).toMatchObject({ type: "tool_use", name: "weather" });
    const assembledArgs = events
      .filter(
        (e) =>
          e.event === "content_block_delta" &&
          (e.json?.delta as { type?: string } | undefined)?.type === "input_json_delta",
      )
      .map((e) => String((e.json?.delta as { partial_json?: string })?.partial_json ?? ""))
      .join("");
    expect(JSON.parse(assembledArgs)).toEqual({ city: "北京" });
    const msgDelta = events.find((e) => e.event === "message_delta");
    expect((msgDelta?.json?.delta as { stop_reason?: string } | undefined)?.stop_reason).toBe(
      "tool_use",
    );

    const streamCharge = await h.waitForChargeByRequestId(streamReqId);
    expect(streamCharge.status).toBe("SETTLED");
    expect(BigInt(streamCharge.output_tokens)).toBe(80n);
  });

  test("12. Error fidelity preserves upstream 400 and 422 in authentic Anthropic JSON with 0 charges and 0 leaked holds", async () => {
    const errOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const balBefore = await h.getWalletCashAtoms(errOrg.orgId);

    for (const fault of [
      {
        status: 400,
        errorCode: "invalid_request_error",
        errorMessage: "thinking.budget_tokens must be >= 1024",
      },
      {
        status: 422,
        errorCode: "unprocessable_entity",
        errorMessage: "Unsupported tool schema draft-2020-12 keyword",
      },
    ]) {
      h.mock.scenarios.set("claude-sonnet-4-6", fault);
      const res = await postMessages(
        {
          model: "claude-sonnet-4-6",
          max_tokens: 1024,
          messages: [{ role: "user", content: `trigger ${fault.status}` }],
        },
        { key: errOrg.rawKey },
      );
      expect(res.status).toBe(fault.status);
      expect(await res.json()).toEqual({
        type: "error",
        error: { type: fault.errorCode, message: fault.errorMessage },
      });
    }

    expect(await h.countChargesForOrg(errOrg.orgId)).toBe(0);
    expect(await h.getWalletCashAtoms(errOrg.orgId)).toBe(balBefore);
    await h.assertNoLeakedHolds(errOrg.orgId);
  });

  test("13. Multi-block system array with cache_control and Bearer vs x-api-key auth equivalence", async () => {
    h.mock.scenarios.set("claude-sonnet-4-6", {
      inputTokensOverride: 200,
      cacheReadTokens: 100,
      cacheWrite5mTokens: 50,
      cacheWrite1hTokens: 0,
      outputTokens: 40,
      output: "Auth equivalence verified.",
    });

    const systemBlocks = [
      { type: "text", text: "You are Claude Code." },
      { type: "text", text: "Workspace instructions block.", cache_control: { type: "ephemeral" } },
    ];

    for (const authKind of ["x-api-key", "bearer"] as const) {
      const res = await postMessages(
        {
          model: "claude-sonnet-4-6",
          max_tokens: 512,
          system: systemBlocks,
          messages: [{ role: "user", content: `Auth check via ${authKind}` }],
        },
        { authKind },
      );
      expect(res.status).toBe(200);
      expect(h.mock.stats.lastRequestBody?.system).toEqual(systemBlocks);
      expect((await h.waitForChargeByRequestId(res.headers.get("x-request-id")!)).status).toBe(
        "SETTLED",
      );
    }
    await h.assertConserved();
  });
});
