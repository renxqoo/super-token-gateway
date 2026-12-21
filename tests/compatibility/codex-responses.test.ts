import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createCompatibilityHarness, parseSseEvents, type SeededOrg } from "./harness.ts";

let h!: Awaited<ReturnType<typeof createCompatibilityHarness>>;
let org!: SeededOrg;

beforeAll(async () => {
  h = await createCompatibilityHarness("codex_responses");

  const oaiCh = await h.seedChannel({
    name: "openai-responses-main",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    priority: 100,
    keys: [{ label: "oai-r1", secret: "sk-oai-resp-key1" }],
  });
  const antCh = await h.seedChannel({
    name: "anthropic-responses-bridge",
    providerPreset: "anthropic",
    baseUrlPath: "/anthropic",
    priority: 100,
    keys: [{ label: "ant-r1", secret: "sk-ant-resp-key1" }],
  });

  await h.seedModel({
    publicId: "codex-o3",
    displayName: "Codex o3",
    providerFamily: "openai",
    capabilities: ["responses", "chat", "reasoning", "tools"],
    contextWindow: 200_000,
    maxOutputTokens: 32_768,
    routes: [{ channelId: oaiCh.channelId, upstreamModelId: "codex-o3", priority: 100 }],
    supplierRatesUsd: {
      input: "2.00",
      output: "8.00",
      cache_read: "0.50",
      reasoning: "10.00",
    },
    customerRatesUsd: {
      input: "3.00",
      output: "12.00",
      cache_read: "0.75",
      reasoning: "15.00",
    },
  });

  await h.seedModel({
    publicId: "responses-via-anthropic",
    displayName: "Responses bridged to Anthropic",
    providerFamily: "anthropic",
    capabilities: ["responses", "messages"],
    contextWindow: 200_000,
    maxOutputTokens: 16_384,
    routes: [
      { channelId: antCh.channelId, upstreamModelId: "claude-bridge-upstream", priority: 100 },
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

describe("D2. Codex (OpenAI Responses) compatibility matrix", () => {
  test("1. /v1/responses unary returns response object, completed status, output, and exact PG usage settlement", async () => {
    h.mock.scenarios.set("codex-o3", {
      promptTokensOverride: 1500,
      cacheReadTokens: 500,
      outputTokens: 600,
      reasoningTokensOverride: 200,
      output: "Unary response from Codex.",
    });

    const res = await h.postJson(
      "/v1/responses",
      {
        model: "codex-o3",
        input: "Generate a clean TypeScript helper.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const body = (await res.json()) as {
      id: string;
      object: string;
      status: string;
      model: string;
      output: { type: string; content?: { type: string; text?: string }[] }[];
      usage: {
        input_tokens: number;
        output_tokens: number;
        input_tokens_details: { cached_tokens: number };
        output_tokens_details: { reasoning_tokens: number };
      };
    };
    expect(body.object).toBe("response");
    expect(body.status).toBe("completed");
    expect(body.model).toBe("codex-o3");
    expect(body.output[0]?.type).toBe("message");
    expect(body.output[0]?.content?.[0]?.text).toBe("Unary response from Codex.");
    expect(body.usage.input_tokens).toBe(1500);
    expect(body.usage.output_tokens).toBe(600);
    expect(body.usage.input_tokens_details.cached_tokens).toBe(500);
    expect(body.usage.output_tokens_details.reasoning_tokens).toBe(200);

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(charge.operation).toBe("responses");
    expect(BigInt(charge.input_tokens)).toBe(1000n);
    expect(BigInt(charge.cache_read_tokens)).toBe(500n);
    expect(BigInt(charge.output_tokens)).toBe(600n);
    expect(BigInt(charge.reasoning_tokens)).toBe(200n);

    const expectedCustomer = 1000n * 3_000n + 500n * 750n + 400n * 12_000n + 200n * 15_000n;
    const expectedSupplier = 1000n * 2_000n + 500n * 500n + 400n * 8_000n + 200n * 10_000n;
    expect(BigInt(charge.customer_cost_atoms)).toBe(expectedCustomer);
    expect(BigInt(charge.supplier_cost_usd_atoms)).toBe(expectedSupplier);
    await h.assertNoLeakedHolds(org.orgId);
  });

  test("2. /v1/responses streaming emits complete SSE lifecycle events in exact order and meters usage", async () => {
    h.mock.scenarios.set("codex-o3", {
      promptTokensOverride: 800,
      cacheReadTokens: 200,
      outputTokens: 300,
      reasoningTokensOverride: 0,
      repeat: 3,
      output: "part-",
    });

    const res = await h.postJson(
      "/v1/responses",
      {
        model: "codex-o3",
        stream: true,
        input: "Stream complete lifecycle.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());
    const names = events.map((e) => e.event);

    expect(names).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.delta",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ]);

    const assembled = events
      .filter((e) => e.event === "response.output_text.delta")
      .map((e) => String(e.json?.delta ?? ""))
      .join("");
    expect(assembled).toBe("part-part-part-");
    const doneEvt = events.find((e) => e.event === "response.output_text.done");
    expect(doneEvt?.json?.text).toBe("part-part-part-");

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
    expect(BigInt(charge.input_tokens)).toBe(600n);
    expect(BigInt(charge.cache_read_tokens)).toBe(200n);
    expect(BigInt(charge.output_tokens)).toBe(300n);
  });

  test("3. Reasoning item fidelity (unary and streaming) preserves summary, encrypted_content, and meters reasoning_tokens", async () => {
    const encryptedBlob = "gAAAAABencrypted_codex_reasoning_state_v6==";
    h.mock.scenarios.set("codex-o3", {
      extendedThinking: true,
      thinkingText: "Checking AST boundaries and exact token usage.",
      thinkingSignature: encryptedBlob,
      promptTokensOverride: 1000,
      cacheReadTokens: 0,
      outputTokens: 500,
      reasoningTokensOverride: 350,
      output: "Verified AST boundaries.",
    });

    const unaryRes = await h.postJson(
      "/v1/responses",
      {
        model: "codex-o3",
        reasoning: { effort: "high", summary: "auto" },
        input: "Audit boundaries unary.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(unaryRes.status).toBe(200);
    const unaryReqId = unaryRes.headers.get("x-request-id")!;
    const unaryBody = (await unaryRes.json()) as {
      output: {
        type: string;
        summary?: { type: string; text: string }[];
        encrypted_content?: string;
      }[];
    };
    const reasoningItem = unaryBody.output.find((item) => item.type === "reasoning");
    expect(reasoningItem).toBeDefined();
    expect(reasoningItem?.summary).toEqual([
      { type: "summary_text", text: "Checking AST boundaries and exact token usage." },
    ]);
    expect(reasoningItem?.encrypted_content).toBe(encryptedBlob);

    const unaryCharge = await h.waitForChargeByRequestId(unaryReqId);
    expect(BigInt(unaryCharge.reasoning_tokens)).toBe(350n);
    expect(BigInt(unaryCharge.output_tokens)).toBe(500n);

    const streamRes = await h.postJson(
      "/v1/responses",
      {
        model: "codex-o3",
        stream: true,
        reasoning: { effort: "high", summary: "auto" },
        input: "Audit boundaries stream.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(streamRes.status).toBe(200);
    const streamReqId = streamRes.headers.get("x-request-id")!;
    const events = parseSseEvents(await streamRes.text());

    const summaryDelta = events.find((e) => e.event === "response.reasoning_summary_text.delta");
    expect(summaryDelta?.json?.delta).toBe("Checking AST boundaries and exact token usage.");
    const reasoningDone = events.find(
      (e) =>
        e.event === "response.output_item.done" &&
        (e.json?.item as { type?: string } | undefined)?.type === "reasoning",
    );
    expect(
      (reasoningDone?.json?.item as { encrypted_content?: string } | undefined)?.encrypted_content,
    ).toBe(encryptedBlob);

    const streamCharge = await h.waitForChargeByRequestId(streamReqId);
    expect(BigInt(streamCharge.reasoning_tokens)).toBe(350n);
    expect(BigInt(streamCharge.output_tokens)).toBe(500n);
  });

  test("4. Function call streaming emits output_item.added -> function_call_arguments.delta -> done -> output_item.done with exact call_id and JSON", async () => {
    h.mock.scenarios.set("codex-o3", {
      tools: true,
      promptTokensOverride: 400,
      cacheReadTokens: 0,
      outputTokens: 100,
      reasoningTokensOverride: 0,
    });

    const res = await h.postJson(
      "/v1/responses",
      {
        model: "codex-o3",
        stream: true,
        tools: [
          {
            type: "function",
            name: "weather",
            description: "Fetch weather",
            parameters: { type: "object", properties: { city: { type: "string" } } },
          },
        ],
        input: "Check weather in Beijing.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    const requestId = res.headers.get("x-request-id")!;
    const events = parseSseEvents(await res.text());
    const names = events.map((e) => e.event);

    expect(names).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.function_call_arguments.delta",
      "response.function_call_arguments.delta",
      "response.function_call_arguments.done",
      "response.output_item.done",
      "response.completed",
    ]);

    const addedItem = events[2]?.json?.item as {
      type: string;
      call_id: string;
      name: string;
    };
    expect(addedItem.type).toBe("function_call");
    expect(addedItem.name).toBe("weather");
    expect(addedItem.call_id).toBeTruthy();

    const streamedArgs = events
      .filter((e) => e.event === "response.function_call_arguments.delta")
      .map((e) => String(e.json?.delta ?? ""))
      .join("");
    expect(JSON.parse(streamedArgs)).toEqual({ city: "北京" });

    const argsDone = events.find((e) => e.event === "response.function_call_arguments.done");
    expect(argsDone?.json?.arguments).toBe(streamedArgs);

    const itemDone = events.find((e) => e.event === "response.output_item.done")?.json?.item as {
      call_id: string;
      arguments: string;
      status: string;
    };
    expect(itemDone.call_id).toBe(addedItem.call_id);
    expect(itemDone.arguments).toBe(streamedArgs);
    expect(itemDone.status).toBe("completed");

    const charge = await h.waitForChargeByRequestId(requestId);
    expect(charge.status).toBe("SETTLED");
  });

  test("5. Multi-turn function_call_output continuation returns completed final answer", async () => {
    h.mock.scenarios.set("codex-o3", {
      weatherAgent: true,
      promptTokensOverride: 350,
      cacheReadTokens: 0,
      outputTokens: 80,
      reasoningTokensOverride: 0,
      output: "Beijing weather is 17°C and clear.",
    });

    const tools = [
      {
        type: "function",
        name: "weather",
        description: "Get city weather",
        parameters: { type: "object", properties: { city: { type: "string" } } },
      },
    ];

    const t1Res = await h.postJson(
      "/v1/responses",
      { model: "codex-o3", tools, input: "What is the weather in 北京?" },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(t1Res.status).toBe(200);
    const t1 = (await t1Res.json()) as {
      output: { type: string; call_id?: string; name?: string; arguments?: string }[];
    };
    const fnCall = t1.output.find((o) => o.type === "function_call");
    expect(fnCall?.name).toBe("weather");
    expect(fnCall?.call_id).toBeTruthy();

    const t2Res = await h.postJson(
      "/v1/responses",
      {
        model: "codex-o3",
        tools,
        input: [
          { type: "message", role: "user", content: "What is the weather in 北京?" },
          {
            type: "function_call",
            call_id: fnCall!.call_id,
            name: fnCall!.name,
            arguments: fnCall!.arguments,
          },
          {
            type: "function_call_output",
            call_id: fnCall!.call_id,
            output: JSON.stringify({ city: "北京", temperature_c: 17 }),
          },
        ],
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(t2Res.status).toBe(200);
    const t2ReqId = t2Res.headers.get("x-request-id")!;
    const t2 = (await t2Res.json()) as {
      status: string;
      output: { type: string; content?: { type: string; text?: string }[] }[];
    };
    expect(t2.status).toBe("completed");
    expect(t2.output[0]?.content?.[0]?.text).toBe("Beijing weather is 17°C and clear.");
    const charge = await h.waitForChargeByRequestId(t2ReqId);
    expect(charge.status).toBe("SETTLED");
  });

  test("6. Structured Outputs json_schema with strict: true forwards faithfully to upstream and returns schema-valid JSON", async () => {
    const schemaPayload = {
      type: "json_schema",
      name: "patch_plan",
      strict: true,
      schema: {
        type: "object",
        properties: {
          summary: { type: "string" },
          files: { type: "array", items: { type: "string" } },
        },
        required: ["summary", "files"],
        additionalProperties: false,
      },
    };
    const structuredResult = {
      summary: "Fix routing filter",
      files: ["apps/gateway/src/routing.ts"],
    };
    h.mock.scenarios.set("codex-o3", {
      promptTokensOverride: 200,
      cacheReadTokens: 0,
      outputTokens: 60,
      reasoningTokensOverride: 0,
      output: JSON.stringify(structuredResult),
    });

    const res = await h.postJson(
      "/v1/responses",
      {
        model: "codex-o3",
        input: "Return patch plan JSON.",
        text: { format: schemaPayload },
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(res.status).toBe(200);
    expect((h.mock.stats.lastRequestBody?.text as { format?: unknown })?.format).toEqual(
      schemaPayload,
    );

    const body = (await res.json()) as {
      output: { content?: { text?: string }[] }[];
    };
    const rawText = body.output[0]?.content?.[0]?.text ?? "";
    expect(JSON.parse(rawText)).toEqual(structuredResult);
  });

  test("7. /v1/responses/input_tokens forwards to OpenAI upstream and returns { input_tokens } with 0 billing charges", async () => {
    const countOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const balBefore = await h.getWalletCashAtoms(countOrg.orgId);

    const res = await h.postJson(
      "/v1/responses/input_tokens",
      {
        model: "codex-o3",
        instructions: "Follow strict TypeScript rules.",
        input: "Count tokens for Codex input.",
      },
      { auth: { kind: "bearer", key: countOrg.rawKey } },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { input_tokens: number };
    expect(json.input_tokens).toBeGreaterThan(0);
    expect(h.mock.stats.countTokensRequests).toBe(1);
    expect(h.mock.stats.lastRequestHeaders?.authorization).toBe("Bearer sk-oai-resp-key1");
    expect(await h.countChargesForOrg(countOrg.orgId)).toBe(0);
    expect(await h.getWalletCashAtoms(countOrg.orgId)).toBe(balBefore);
    await h.assertNoLeakedHolds(countOrg.orgId);
  });

  test("8. Cross-protocol /v1/responses routed to Anthropic Messages upstream translates unary and streaming envelopes and settles usage", async () => {
    h.mock.scenarios.set("claude-bridge-upstream", {
      inputTokensOverride: 500,
      cacheReadTokens: 100,
      cacheWrite5mTokens: 0,
      cacheWrite1hTokens: 0,
      outputTokens: 150,
      output: "Bridged from Anthropic to Responses.",
    });

    const unaryRes = await h.postJson(
      "/v1/responses",
      {
        model: "responses-via-anthropic",
        input: "Explain bridge behavior.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(unaryRes.status).toBe(200);
    const unaryReqId = unaryRes.headers.get("x-request-id")!;
    const unaryBody = (await unaryRes.json()) as {
      object: string;
      status: string;
      model: string;
      output: { type: string; content?: { type: string; text?: string }[] }[];
      usage: { input_tokens: number; output_tokens: number };
    };
    expect(unaryBody.object).toBe("response");
    expect(unaryBody.status).toBe("completed");
    expect(unaryBody.model).toBe("responses-via-anthropic");
    expect(unaryBody.output[0]?.content?.[0]?.text).toBe("Bridged from Anthropic to Responses.");
    expect(unaryBody.usage.input_tokens).toBe(600);
    expect(unaryBody.usage.output_tokens).toBe(150);

    const unaryCharge = await h.waitForChargeByRequestId(unaryReqId);
    expect(BigInt(unaryCharge.input_tokens)).toBe(500n);
    expect(BigInt(unaryCharge.cache_read_tokens)).toBe(100n);
    expect(BigInt(unaryCharge.output_tokens)).toBe(150n);
    expect(BigInt(unaryCharge.customer_cost_atoms)).toBe(
      500n * 4_000n + 100n * 400n + 150n * 20_000n,
    );

    const streamRes = await h.postJson(
      "/v1/responses",
      {
        model: "responses-via-anthropic",
        stream: true,
        input: "Stream via Anthropic bridge.",
      },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(streamRes.status).toBe(200);
    const streamReqId = streamRes.headers.get("x-request-id")!;
    const events = parseSseEvents(await streamRes.text());
    const names = events.map((e) => e.event);
    expect(names[0]).toBe("response.created");
    expect(names).toContain("response.output_item.added");
    expect(names).toContain("response.content_part.added");
    expect(names).toContain("response.output_text.delta");
    expect(names).toContain("response.output_text.done");
    expect(names).toContain("response.content_part.done");
    expect(names).toContain("response.output_item.done");
    expect(names.at(-1)).toBe("response.completed");

    const streamCharge = await h.waitForChargeByRequestId(streamReqId);
    expect(streamCharge.status).toBe("SETTLED");
    expect(BigInt(streamCharge.output_tokens)).toBe(150n);
  });

  test("9. Upstream 400 and 422 errors on /v1/responses preserve status and payload verbatim with 0 charges and 0 leaked holds", async () => {
    const errOrg = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });
    const balBefore = await h.getWalletCashAtoms(errOrg.orgId);

    h.mock.scenarios.set("codex-o3", {
      status: 400,
      errorCode: "invalid_value",
      errorMessage: "Unsupported reasoning.effort value",
    });
    const res400 = await h.postJson(
      "/v1/responses",
      { model: "codex-o3", input: "bad effort" },
      { auth: { kind: "bearer", key: errOrg.rawKey } },
    );
    expect(res400.status).toBe(400);
    expect(await res400.text()).toContain("Unsupported reasoning.effort value");

    h.mock.scenarios.set("claude-bridge-upstream", {
      status: 422,
      errorCode: "unprocessable_entity",
      errorMessage: "Schema validation failed upstream",
    });
    const res422 = await h.postJson(
      "/v1/responses",
      { model: "responses-via-anthropic", input: "bad cross-protocol schema" },
      { auth: { kind: "bearer", key: errOrg.rawKey } },
    );
    expect(res422.status).toBe(422);
    expect(await res422.text()).toContain("Schema validation failed upstream");

    expect(await h.countChargesForOrg(errOrg.orgId)).toBe(0);
    expect(await h.getWalletCashAtoms(errOrg.orgId)).toBe(balBefore);
    await h.assertNoLeakedHolds(errOrg.orgId);
    await h.assertConserved();
  });
});
