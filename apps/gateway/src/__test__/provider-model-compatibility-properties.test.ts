import { expect, test } from "bun:test";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { chat, jsonFrames, sourceFrames } from "./conversation-moderation-fixture.ts";

test("property: server-side compaction cannot dispatch under a single generation reservation", async () => {
  for (const stream of [false, true]) {
    for (const max_tokens of [16, 128]) {
      const result = await invokeInference(messagesOkBody, {
        operation: "messages",
        stream,
        fields: { max_tokens, context_management: { edits: [{ type: "compact_20260112" }] } },
      });
      expect(result.status, result.wire).toBe(422);
      expect(result.wire).toContain("unmetered_context");
      expect(result.holds).toBe(0);
      expect(result.dispatches).toBe(0);
    }
  }
});

test("property: unexpected internal iterations cannot settle only the final Anthropic turn", async () => {
  const text = { type: "text", text: "OK" };
  const raw = JSON.parse(messagesOkBody);
  for (const stream of [false, true]) {
    for (const earlier of [0, 9, 31]) {
      const usage = {
        input_tokens: 8,
        output_tokens: 3,
        ...(earlier > 0 && {
          iterations: [
            { type: "compaction", input_tokens: earlier, output_tokens: 2 },
            { type: "message", input_tokens: 8, output_tokens: 3 },
          ],
        }),
      };
      const response = stream
        ? sourceFrames([
            {
              type: "message_start",
              message: { ...raw, content: [], usage: { input_tokens: 8, output_tokens: 0 } },
            },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: text.text },
            },
            { type: "content_block_stop", index: 0 },
            { type: "message_delta", delta: { stop_reason: "end_turn" }, usage },
            { type: "message_stop" },
          ])
        : JSON.stringify({ ...raw, usage });
      const result = await invokeInference(response, {
        operation: "messages",
        stream,
        configOverrides: { streamEstimatedSettlement: true },
      });
      expect(result.finalized, result.wire).toEqual([earlier > 0 ? "UNKNOWN" : "SETTLED"]);
      expect(result.settledUsages.length).toBe(earlier > 0 ? 0 : 1);
      expect(result.dispatches).toBe(1);
    }
  }
});

test("property: repeated Responses tool calls in the same container produce one session charge", async () => {
  for (const stream of [false, true]) {
    for (const calls of [1, 2, 3]) {
      const response = {
        id: "resp_tool",
        object: "response",
        status: "completed",
        output: [
          ...Array.from({ length: calls }, (_, i) => ({
            type: "code_interpreter_call",
            id: `ci_${i}`,
            container_id: "cntr_proof",
            status: "completed",
          })),
          {
            type: "message",
            id: "msg_proof",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "Done" }],
          },
        ],
        usage: { input_tokens: 5, output_tokens: 4 },
      };
      const wire = stream
        ? sourceFrames([{ type: "response.completed", response }])
        : JSON.stringify(response);
      const rates = {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
        code_interpreter_sessions: { numerator: "15", denominator: "1" },
      };
      for (const max_tool_calls of [1, 3]) {
        const result = await invokeInference(wire, {
          operation: "responses",
          stream,
          upstreamConfig: {
            base_dialect: "openai_responses",
            usage_dialect: "openai",
            auth: { scheme: "none" },
            endpoints: { default: { path: "/v1/responses" } },
          },
          customerRates: rates,
          supplierRates: rates,
          fields: {
            input: "Run the job",
            max_tool_calls,
            tools: [{ type: "code_interpreter", container: { type: "auto" } }],
          },
        });
        expect(result.dispatches).toBe(1);
        if (calls > max_tool_calls) {
          expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
          expect(result.settledUsages).toHaveLength(0);
        } else {
          expect(result.status, result.wire).toBe(200);
          expect(result.finalized, result.wire).toEqual(["SETTLED"]);
          expect(result.settledUsages[0]).toMatchObject({ code_interpreter_sessions: "1" });
        }
      }
    }
  }
});

test("property: Responses cannot infer a new session charge when the request reuses an existing container", async () => {
  const rate = { numerator: "1", denominator: "1" };
  const rates = { input_tokens: rate, output_tokens: rate, code_interpreter_sessions: rate };
  const response = JSON.stringify({
    id: "resp_tool",
    object: "response",
    status: "completed",
    output: [],
    usage: { input_tokens: 5, output_tokens: 4, code_interpreter_sessions: 1 },
  });
  for (const fromHistory of [false, true]) {
    const result = await invokeInference(response, {
      operation: "responses",
      upstreamConfig: {
        base_dialect: "openai_responses",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        endpoints: { default: { path: "/v1/responses" } },
      },
      customerRates: rates,
      supplierRates: rates,
      fields: {
        input: fromHistory
          ? [
              {
                type: "code_interpreter_call",
                id: "ci_old",
                container_id: "cntr_existing",
                status: "completed",
              },
            ]
          : "Run the job",
        tools: [
          { type: "code_interpreter", container: fromHistory ? { type: "auto" } : "cntr_existing" },
        ],
      },
    });
    expect(result.status, result.wire).toBe(422);
    expect(result.wire).toContain("unmetered_context");
    expect(result.holds).toBe(0);
    expect(result.dispatches).toBe(0);
  }
});

test("property: request output above the account or key TPM cannot dispatch under a truncated estimate", async () => {
  for (const limits of [{ accountTpm: 4500 }, { keyTpm: 4500 }]) {
    const run = (max_tokens: number) =>
      invokeInference(jsonBody, {
        ...limits,
        modelMaxOutputTokens: 8000,
        fields: { max_tokens },
      });
    expect((await run(4000)).status).toBe(200);
    const denied = await run(8000);
    expect(denied.status, denied.wire).toBe(429);
    expect(denied.holds).toBe(0);
    expect(denied.dispatches).toBe(0);
  }
});

test("property: settled exact usage releases unused TPM for the same account and key window", async () => {
  const fields = { max_tokens: 4000 };
  const result = await invokeInference(jsonBody, {
    fields,
    accountTpm: 4500,
    keyTpm: 4500,
    modelMaxOutputTokens: 8000,
    repeatBody: JSON.stringify({
      ...fields,
      model: "test-chat",
      messages: [{ role: "user", content: "another request" }],
    }),
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.repeatResult?.status, JSON.stringify(result.repeatResult)).toBe(200);
  expect(result.dispatches).toBe(2);
  expect(result.finalized).toEqual(["SETTLED", "SETTLED"]);
});

test("property: channel TPM uses the sent bound and returns only unused tokens", async () => {
  const makeRequest = (max_tokens: number) => ({
    max_tokens,
    model: "test-chat",
    messages: [{ role: "user", content: "test" }],
  });
  for (const max_tokens of [8000, 4000]) {
    const result = await invokeInference(jsonBody, {
      channelTpm: 4500,
      modelMaxOutputTokens: 8000,
      fields: { max_tokens },
      repeatBody: JSON.stringify(makeRequest(4000)),
    });
    expect(result.status, result.wire).toBe(max_tokens === 8000 ? 429 : 200);
    expect(result.repeatResult?.status).toBe(200);
    expect(result.dispatches).toBe(max_tokens === 8000 ? 1 : 2);
  }
});

test("property: a WASM request exceeding channel TPM after adaptation does not dispatch", async () => {
  for (const channelTpm of [64, 500]) {
    const result = await invokeInference(jsonBody, {
      channelTpm,
      fields: { max_tokens: 16 },
      wasmRequestTransform: (body) => ({
        ...body,
        messages: [{ role: "user", content: "Expanded prompt. ".repeat(35) }],
      }),
    });
    expect(result.status, result.wire).toBe(channelTpm === 64 ? 429 : 200);
    expect(result.dispatches).toBe(channelTpm === 64 ? 0 : 1);
  }
});

test("property: cross-protocol unary success reports the same usage that was debited", async () => {
  const body = { ...JSON.parse(messagesOkBody), usage: { input_tokens: 10 } };
  const result = await invokeInference(JSON.stringify(body), {
    operation: "chat",
    upstreamKind: "anthropic",
    configOverrides: { streamEstimatedSettlement: true },
  });
  expect(result.status, result.wire).toBe(200);
  const usage = JSON.parse(result.wire).usage;
  expect(usage.prompt_tokens).toBe(10);
  expect(usage.completion_tokens).toBeGreaterThan(0);
  expect(result.settledUsages[0]).toMatchObject({
    input_tokens: "10",
    output_tokens: String(usage.completion_tokens),
  });
});

test("property: Gemini inclusive and exclusive candidate counts settle the same output usage", async () => {
  for (const stream of [false, true]) {
    for (const candidatesTokenCount of [10, 16]) {
      const usageMetadata = {
        promptTokenCount: 20,
        candidatesTokenCount,
        thoughtsTokenCount: 6,
        totalTokenCount: 36,
      };
      const body = { ...JSON.parse(geminiOkBody), usageMetadata };
      const result = await invokeInference(
        stream ? sourceFrames([body], false) : JSON.stringify(body),
        {
          operation: "gemini",
          upstreamKind: "gemini",
          stream,
          configOverrides: { streamEstimatedSettlement: false },
        },
      );
      expect(result.status, result.wire).toBe(200);
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        { input_tokens: "20", output_tokens: "16", reasoning_tokens: "6" },
      ]);
    }
  }
});

test("property: a known exact total reconciles missing output even with text estimation disabled", async () => {
  for (const operation of ["chat", "gemini"] as const) {
    for (const stream of [false, true]) {
      for (const output of [3, 10]) {
        const usage = { prompt_tokens: 10, total_tokens: 10 + output };
        const usageMetadata = { promptTokenCount: 10, totalTokenCount: 10 + output };
        const geminiBody = { ...JSON.parse(geminiOkBody), usageMetadata };
        const source =
          operation === "gemini"
            ? stream
              ? sourceFrames([geminiBody], false)
              : JSON.stringify(geminiBody)
            : stream
              ? sourceFrames(
                  [chat({ content: "answer" }), chat({}, "stop"), { choices: [], usage }],
                  true,
                )
              : JSON.stringify({ ...JSON.parse(jsonBody), usage });
        const result = await invokeInference(source, {
          operation,
          stream,
          configOverrides: { streamEstimatedSettlement: false },
        });
        expect(result.status, result.wire).toBe(200);
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          { input_tokens: "10", output_tokens: String(output) },
        ]);
      }
    }
  }
});

test("property: sparse Gemini usage trailers preserve a verified candidate partition", async () => {
  for (const candidateCount of [10, 16]) {
    for (const trailer of [{ cachedContentTokenCount: 0 }, { thoughtsTokenCount: 6 }]) {
      const body = {
        ...JSON.parse(geminiOkBody),
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: candidateCount,
          thoughtsTokenCount: 6,
          totalTokenCount: 36,
        },
      };
      const result = await invokeInference(
        sourceFrames([body, { usageMetadata: trailer }], false),
        {
          operation: "gemini",
          upstreamKind: "gemini",
          stream: true,
          configOverrides: { streamEstimatedSettlement: false },
        },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages[0]).toMatchObject({
        input_tokens: "20",
        output_tokens: "16",
        reasoning_tokens: "6",
      });
    }
  }
});

test("property: final OpenAI output, cache and total reconstruct a missing prompt count", async () => {
  for (const stream of [false, true]) {
    for (const cached of [0, 5, 12]) {
      const usage = {
        completion_tokens: 3,
        total_tokens: 18,
        prompt_tokens_details: { cached_tokens: cached },
      };
      const body = stream
        ? sourceFrames(
            [chat({ content: "answer" }), chat({}, "stop"), { choices: [], usage }],
            true,
          )
        : JSON.stringify({ ...JSON.parse(jsonBody), usage });
      const result = await invokeInference(body, {
        stream,
        configOverrides: { streamEstimatedSettlement: false },
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        {
          input_tokens: String(15 - cached),
          cached_input_tokens: String(cached),
          output_tokens: "3",
        },
      ]);
    }
  }
});
import {
  invokeInference,
  jsonBody,
  messagesOkBody,
  geminiOkBody,
} from "./proxy-response-harness.ts";

test("property: Qwen thinking controls do not cause a short request to reserve the price ceiling", async () => {
  const rate = { input_tokens: { numerator: "1", denominator: "1" } };
  const options = {
    upstreamConfig: getBuiltinProvider("qwen")!.provider_config,
    upstreamModel: "qwen3-fixture",
    customerRates: rate,
    supplierRates: rate,
  };
  for (const fields of [
    {},
    { enable_thinking: false },
    { enable_thinking: true, thinking_budget: 16 },
  ]) {
    const result = await invokeInference(jsonBody, { ...options, fields });
    expect(result.status, result.wire).toBe(200);
    expect(result.holds).toBe(1);
    expect(Number(result.requestedCustomerAtoms)).toBeLessThan(1000);
    expect(JSON.parse(result.dispatchedBodies[0]!)).toMatchObject(fields);
  }
  const unknown = await invokeInference(jsonBody, { ...options, fields: { unknown_input: true } });
  expect(unknown.status, unknown.wire).toBe(200);
  expect(unknown.requestedCustomerAtoms).toBe("1000");
});

test("property: late Qwen cache and media details agree across settlement and the public usage tail", async () => {
  const upstreamConfig = getBuiltinProvider("qwen")!.provider_config;
  for (const fast of [false, true]) {
    const result = await invokeInference(
      sourceFrames(
        [
          chat({ content: "answer" }),
          chat({}, "stop"),
          {
            choices: [],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 8,
              total_tokens: 108,
              prompt_tokens_details: {
                cached_tokens: 20,
                cache_creation_input_tokens: 30,
                cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 10 },
              },
            },
          },
          {
            choices: [],
            usage: {
              prompt_tokens: 110,
              total_tokens: 118,
              prompt_tokens_details: {
                audio_tokens: 4,
                cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 10 },
              },
            },
          },
        ],
        true,
      ),
      { upstreamConfig, fast, stream: true, fields: { stream_options: { include_usage: true } } },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([
      {
        input_tokens: "50",
        cached_input_tokens: "20",
        cache_write_tokens: "40",
        cache_write_5m_tokens: "30",
        cache_write_1h_tokens: "10",
        output_tokens: "8",
        audio_input_tokens: "4",
      },
    ]);
    expect(jsonFrames(result.wire).at(-1)?.usage).toMatchObject({
      prompt_tokens: 110,
      completion_tokens: 8,
      total_tokens: 118,
      prompt_tokens_details: {
        cached_tokens: 20,
        cache_write_tokens: 40,
        cache_creation_input_tokens: 40,
        audio_tokens: 4,
        cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 10 },
      },
    });
  }
});

test("property: Gemini schemas beyond the input ceiling cannot reserve funds or dispatch", async () => {
  const rate = { input_tokens: { numerator: "1", denominator: "1" } };
  for (const schemaField of ["responseSchema", "responseJsonSchema", "responseFormat"] as const) {
    for (const size of [8, 5000]) {
      const schema = { type: "object", properties: { ["x".repeat(size)]: { type: "string" } } };
      const generationConfig =
        schemaField === "responseFormat"
          ? { responseFormat: { text: { mimeType: "APPLICATION_JSON", schema } } }
          : { [schemaField]: schema, responseMimeType: "application/json" };
      const result = await invokeInference(geminiOkBody, {
        operation: "gemini",
        upstreamKind: "gemini",
        customerRates: rate,
        supplierRates: rate,
        fields: { generationConfig },
      });
      if (size === 8) {
        expect(result.status, result.wire).toBe(200);
        expect(result.dispatches).toBe(1);
      } else {
        expect(result.status, result.wire).toBe(422);
        expect(result.wire).toContain("billing_ceiling");
        expect(result.holds).toBe(0);
        expect(result.dispatches).toBe(0);
      }
    }
  }
});

test("property: encrypted Responses reasoning that cannot cross protocols is rejected before reservation", async () => {
  for (const conversion_mode of ["strict", "compat"] as const) {
    for (const summary of [[], [{ type: "summary_text", text: "prior reasoning" }]]) {
      const result = await invokeInference(messagesOkBody, {
        operation: "responses",
        upstreamKind: "anthropic",
        requestPolicy: { conversion_mode },
        fields: {
          input: [
            { type: "reasoning", encrypted_content: "opaque provider bytes", summary },
            { type: "message", role: "user", content: [{ type: "input_text", text: "continue" }] },
          ],
        },
      });
      expect(result.status, result.wire).toBe(422);
      expect(result.wire).toContain("conversion_loss");
      expect(result.holds).toBe(0);
      expect(result.dispatches).toBe(0);
    }
  }
});

test("post-transform Gemini thinking always leaves an available answer token", async () => {
  for (const max of [127, 128, 129, 254, 255, 256, 257, 512]) {
    const result = await invokeInference(geminiOkBody, {
      upstreamKind: "gemini",
      upstreamModel: "gemini-2.5-pro",
      modelMaxOutputTokens: 256,
      fields: { reasoning_effort: "high" },
      overrides: {
        request_transforms: [{ op: "clamp", path: "generationConfig.maxOutputTokens", max }],
      },
    });
    if (result.status === 200) {
      const sent = JSON.parse(result.dispatchedBodies[0]!).generationConfig;
      expect(sent.maxOutputTokens).toBe(Math.min(max, 256));
      expect(sent.thinkingConfig.thinkingBudget).toBeGreaterThanOrEqual(128);
      expect(sent.thinkingConfig.thinkingBudget).toBeLessThan(sent.maxOutputTokens);
      expect(result.finalized).toEqual(["SETTLED"]);
    } else {
      expect(result.status, result.wire).toBe(422);
      expect(result.wire).toContain("conversion_loss");
      expect(result.holds).toBe(0);
      expect(result.dispatches).toBe(0);
    }
    if (max <= 128) expect(result.status).toBe(422);
    if (max >= 256) expect(result.status).toBe(200);
  }
});

test("integer thinking budgets stay distinguishable from nearby exact decimal inputs", async () => {
  for (const integral of [128, 142, 200]) {
    for (const ending of ["", ".000000000000000000001", ".999999999999999999999"]) {
      const literal = String(integral) + ending;
      const result = await invokeInference(geminiOkBody, {
        operation: "gemini",
        upstreamKind: "gemini",
        upstreamModel: "gemini-2.5-pro",
        modelMaxOutputTokens: 256,
        rawJsonBody:
          '{"model":"test-chat","contents":[{"role":"user","parts":[{"text":"ok"}]}],"generationConfig":{"thinkingConfig":{"thinkingBudget":' +
          literal +
          "}}}",
      });
      expect(result.status, result.wire).toBe(ending ? 422 : 200);
      if (ending) {
        expect(result.wire).toContain("unsupported_capability");
        expect(result.holds).toBe(0);
        expect(result.dispatches).toBe(0);
      } else {
        expect(
          JSON.parse(result.dispatchedBodies[0]!).generationConfig.thinkingConfig.thinkingBudget,
        ).toBe(integral);
      }
    }
  }
});

test("valid Chat history converts and an invalid message element rejects before the hold", async () => {
  const originals = [
    { role: "user", content: "a" },
    { role: "assistant", content: "b" },
    { role: "user", content: "c" },
  ];
  const ok = await invokeInference(geminiOkBody, {
    upstreamKind: "gemini",
    fields: { messages: originals },
  });
  expect(ok.status, ok.wire).toBe(200);
  expect(ok.dispatches).toBe(1);
  for (const invalid of [null, 17, "unstructured"]) {
    for (let index = 0; index <= originals.length; index++) {
      const messages: unknown[] = [...originals];
      messages.splice(index, 0, invalid);
      const result = await invokeInference(geminiOkBody, {
        upstreamKind: "gemini",
        fields: { messages },
      });
      expect(result.status, result.wire).toBe(400);
      expect(result.wire).toContain("invalid_request");
      expect(result.holds).toBe(0);
      expect(result.dispatches).toBe(0);
    }
  }
});

test("each Responses tool result keeps its own media sequence and ID in Messages history", async () => {
  const text = { type: "input_text", text: "ok" };
  for (const count of [1, 2, 4]) {
    for (const imageFirst of [false, true]) {
      const ids = Array.from({ length: count }, (_, i) => "call_" + i);
      const dataFor = (index: number) => Buffer.from("test" + index).toString("base64");
      const mimeFor = (index: number) => (index % 2 ? "image/jpeg" : "image/png");
      const history = [
        { type: "message", role: "user", content: "inspect" },
        ...ids.map((call_id) => ({
          type: "function_call",
          call_id,
          name: "inspect",
          arguments: "{}",
        })),
        ...ids.map((call_id, index) => {
          const image = {
            type: "input_image",
            image_url: "data:" + mimeFor(index) + ";base64," + dataFor(index),
          };
          return {
            type: "function_call_output",
            call_id,
            output: imageFirst ? [image, text] : [text, image],
          };
        }),
      ];
      const result = await invokeInference(messagesOkBody, {
        operation: "responses",
        upstreamKind: "anthropic",
        fields: { input: history },
      });
      expect(result.status, result.wire).toBe(200);
      const outputs = JSON.parse(result.dispatchedBodies[0]!).messages.at(-1).content;
      expect(outputs).toEqual(
        ids.map((id, index) => {
          const targetText = { type: "text", text: "ok" };
          const media = {
            type: "image",
            source: { type: "base64", media_type: mimeFor(index), data: dataFor(index) },
          };
          return {
            type: "tool_result",
            tool_use_id: id,
            content: imageFirst ? [media, targetText] : [targetText, media],
          };
        }),
      );
    }
  }
});

test("property: only allowed fallback routes contribute an ingress output budget", async () => {
  for (const limits of [{ accountTpm: 40 }, { keyTpm: 40 }]) {
    const run = (preference: object, models: string[], revokedBackup = false) =>
      invokeInference(jsonBody.replace('"completion_tokens":2', '"completion_tokens":1'), {
        ...limits,
        modelMaxOutputTokens: 1,
        backupRequestPolicy: {},
        revokedBackup,
        fallbackUsesBackup: true,
        fallbackModel: "large-fallback",
        fallbackMaxOutputTokens: 80,
        fields: { provider: preference, models },
      });
    for (const preference of [{ only: ["chat-channel"] }, { ignore: ["backup-channel"] }]) {
      const primary = await run(preference, []);
      expect(primary.status, primary.wire).toBe(200);
      const excluded = await run(preference, ["large-fallback"]);
      expect(excluded.status, excluded.wire).toBe(200);
      expect(excluded.dispatchedBodies).toEqual(primary.dispatchedBodies);
    }
    const allowed = await run({ only: ["chat-channel", "backup-channel"] }, ["large-fallback"]);
    expect([allowed.status, allowed.holds, allowed.dispatches]).toEqual([429, 0, 0]);
    const revoked = await run({}, ["large-fallback"], true);
    expect(revoked.status, revoked.wire).toBe(200);
    expect(revoked.dispatchedBodies).toHaveLength(1);
  }
});
