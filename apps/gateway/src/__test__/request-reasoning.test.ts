import { expect, test } from "bun:test";
import {
  type DeclarativeProviderConfig,
  numberLiteral,
  parseClientJson,
  stringifyExact,
} from "@gateway/ai";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { parseGeminiActionPath } from "../inference/http.ts";
import { bodyForModel } from "../inference/routing-extensions.ts";
import { declarativeProviderConfigSchema } from "../internal-provider-schemas.ts";
import { sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each([
  ["summarized", false, false],
  ["omitted", false, false],
  ["summarized", true, false],
  ["omitted", true, false],
  ["summarized", true, true],
  ["omitted", true, true],
] as const)(
  "symptom: Messages thinking.display=%s returns 422 with a Responses upstream (stream=%s, fast=%s)",
  async (display, stream, fast) => {
    const reasoningVisible = display === "summarized";
    const summary = "Check the assumptions.";
    const rawReasoning = "Private upstream reasoning.";
    const responseText = "Here is the result.";
    const usage = {
      input_tokens: 5,
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 3 },
    };
    const upstream = stream
      ? sourceFrames([
          { type: "response.reasoning_text.delta", output_index: 0, delta: rawReasoning },
          { type: "response.reasoning_summary_text.delta", output_index: 0, delta: summary },
          { type: "response.output_text.delta", output_index: 1, delta: responseText },
          { type: "response.completed", response: { status: "completed", usage } },
        ])
      : JSON.stringify({
          status: "completed",
          output: [
            { type: "reasoning", content: [{ type: "reasoning_text", text: rawReasoning }] },
            {
              type: "reasoning",
              summary: [{ type: "summary_text", text: summary }],
            },
            { type: "message", content: [{ type: "output_text", text: responseText }] },
          ],
          usage,
        });
    const res = await invokeInference(upstream, {
      operation: "messages",
      upstreamKind: "openai",
      overrides: { path_override: "/v1/responses", upstream_protocol: "responses" },
      fields: { thinking: { type: "adaptive", display }, output_config: { effort: "high" } },
      stream,
      fast,
    });

    expect(res.status, res.wire).toBe(200);
    expect(res.dispatchedBodies).toHaveLength(1);
    expect(JSON.parse(res.dispatchedBodies[0]!).reasoning).toEqual(
      reasoningVisible ? { effort: "high", summary: "auto" } : { effort: "high" },
    );
    expect(res.wire).toContain(responseText);
    expect(res.wire).not.toContain(rawReasoning);
    if (reasoningVisible) expect(res.wire).toContain(summary);
    else {
      expect(res.wire).not.toContain(summary);
      expect(res.wire).not.toContain('"type":"thinking');
    }
    expect(res.finalized).toEqual(["SETTLED"]);
    expect(res.settledUsages[0]).toMatchObject({ output_tokens: "8", reasoning_tokens: "3" });
  },
);

test("symptom: adaptive Messages forces a reasoning level for a Responses model with its own default", async () => {
  const upstream = JSON.stringify({
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text: "answer" }] }],
    usage: { input_tokens: 5, output_tokens: 8 },
  });
  const invoke = (declared: boolean, conversion_mode: "strict" | "compat") =>
    invokeInference(upstream, {
      operation: "messages",
      upstreamModel: "vendor-custom",
      upstreamConfig: declarativeProviderConfigSchema.parse({
        base_dialect: "openai_responses",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        endpoints: { messages: { path: "/v1/responses" } },
        model_profiles: declared
          ? { "vendor-custom": { reasoning: { kind: "effort", adaptive_by_default: true } } }
          : {},
      }) as DeclarativeProviderConfig,
      requestPolicy: { conversion_mode },
      fields: { thinking: { type: "adaptive", display: "summarized" } },
    });

  const declared = await invoke(true, "strict");
  expect(declared.status, declared.wire).toBe(200);
  expect(JSON.parse(declared.dispatchedBodies[0]!).reasoning).toEqual({ summary: "auto" });
  expect(declared.responseHeaders.get("x-gateway-dropped-fields")).toBeNull();

  const unverified = await invoke(false, "strict");
  expect(unverified.status).toBe(422);
  expect(JSON.parse(unverified.wire).error).toMatchObject({
    code: "conversion_loss",
    message: expect.stringContaining("thinking.type"),
  });
  expect([unverified.dispatches, unverified.holds]).toEqual([0, 0]);

  const compat = await invoke(false, "compat");
  expect(compat.status, compat.wire).toBe(200);
  expect(compat.responseHeaders.get("x-gateway-dropped-fields")).toBe("thinking.type");
  expect(JSON.parse(compat.dispatchedBodies[0]!).reasoning).toEqual({ summary: "auto" });
});

test.each([false, true])(
  "symptom: Chat rejects adaptive Messages asking to hide reasoning (stream=%s)",
  async (stream) => {
    const privateText = "Upstream thought";
    const content = "answer";
    const usage = {
      prompt_tokens: 5,
      completion_tokens: 8,
      completion_tokens_details: { reasoning_tokens: 3 },
    };
    const upstream = stream
      ? sourceFrames(
          [
            { choices: [{ delta: { reasoning_content: privateText } }] },
            { choices: [{ delta: { content } }] },
            { choices: [{ delta: {}, finish_reason: "stop" }], usage },
          ],
          true,
        )
      : JSON.stringify({
          choices: [
            { message: { content, reasoning_content: privateText }, finish_reason: "stop" },
          ],
          usage,
        });
    const res = await invokeInference(upstream, {
      operation: "messages",
      upstreamKind: "openai",
      upstreamConfig: {
        ...getBuiltinProvider("openai")!.provider_config,
        reasoning_field: "reasoning_content",
      },
      requestPolicy: { conversion_mode: "compat" },
      fields: { thinking: { type: "adaptive", display: "omitted" } },
      stream,
    });
    expect(res.status, res.wire).toBe(200);
    expect(JSON.parse(res.dispatchedBodies[0]!).reasoning_effort).toBeUndefined();
    expect(res.responseHeaders.get("x-gateway-dropped-fields")).toBe("thinking.type");
    expect(res.wire).toContain(content);
    expect(res.wire).not.toContain(privateText);
    expect(res.finalized).toEqual(["SETTLED"]);
    expect(res.settledUsages[0]).toMatchObject({ output_tokens: "8", reasoning_tokens: "3" });
  },
);

test("symptom: :thinking model suffix is ignored for responses, messages, and gemini requests", () => {
  expect(parseGeminiActionPath("MiniMax-M4:thinking:streamGenerateContent")).toEqual({
    model: "MiniMax-M4:thinking",
    stream: true,
  });

  const parsed = { modelName: "MiniMax-M4", enableThinking: true };

  expect(
    bodyForModel({ model: "MiniMax-M4:thinking", messages: [] }, "chat", parsed),
  ).toMatchObject({
    model: "MiniMax-M4",
    reasoning_effort: "medium",
  });
  expect(
    bodyForModel(
      { model: "MiniMax-M4:thinking", messages: [], reasoning_effort: "high" },
      "chat",
      parsed,
    ),
  ).toMatchObject({
    model: "MiniMax-M4",
    reasoning_effort: "high",
  });

  expect(bodyForModel({ model: "MiniMax-M4:thinking", input: "Hi" }, "responses", parsed)).toEqual({
    model: "MiniMax-M4",
    input: "Hi",
    reasoning: { effort: "medium" },
  });
  expect(
    bodyForModel(
      { model: "MiniMax-M4:thinking", input: "Hi", reasoning: { summary: "auto" } },
      "responses",
      parsed,
    ),
  ).toEqual({
    model: "MiniMax-M4",
    input: "Hi",
    reasoning: { summary: "auto", effort: "medium" },
  });
  expect(
    bodyForModel(
      { model: "MiniMax-M4:thinking", input: "Hi", reasoning: { effort: "low" } },
      "responses",
      parsed,
    ),
  ).toEqual({
    model: "MiniMax-M4",
    input: "Hi",
    reasoning: { effort: "low" },
  });

  expect(bodyForModel({ model: "MiniMax-M4:thinking", messages: [] }, "messages", parsed)).toEqual({
    model: "MiniMax-M4",
    messages: [],
    output_config: { effort: "medium" },
  });
  expect(
    bodyForModel(
      {
        model: "MiniMax-M4:thinking",
        messages: [],
        output_config: { format: { type: "json_schema" } },
      },
      "messages",
      parsed,
    ),
  ).toEqual({
    model: "MiniMax-M4",
    messages: [],
    output_config: { format: { type: "json_schema" }, effort: "medium" },
  });
  expect(
    bodyForModel(
      { model: "MiniMax-M4:thinking", messages: [], thinking: { type: "disabled" } },
      "messages",
      parsed,
    ),
  ).toEqual({
    model: "MiniMax-M4",
    messages: [],
    thinking: { type: "disabled" },
  });

  expect(bodyForModel({ model: "MiniMax-M4:thinking", contents: [] }, "gemini", parsed)).toEqual({
    model: "MiniMax-M4",
    contents: [],
    generationConfig: { thinkingConfig: { thinkingLevel: "MEDIUM" } },
  });
  const parsedGemini = parseClientJson(
    '{"model":"MiniMax-M4:thinking","contents":[],"generationConfig":{"maxOutputTokens":9007199254740993}}',
  ) as Record<string, unknown>;
  const enrichedGemini = bodyForModel(parsedGemini, "gemini", parsed);
  expect(
    numberLiteral(enrichedGemini.generationConfig as Record<string, unknown>, "maxOutputTokens"),
  ).toBe("9007199254740993");
  expect(stringifyExact(enrichedGemini)).toContain('"maxOutputTokens":9007199254740993');
  expect((enrichedGemini.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({
    thinkingLevel: "MEDIUM",
  });

  const parsedSnake = parseClientJson(
    '{"model":"MiniMax-M4:thinking","contents":[],"generation_config":{"max_output_tokens":9007199254740993}}',
  ) as Record<string, unknown>;
  const enrichedSnake = bodyForModel(parsedSnake, "gemini", parsed);
  expect(
    numberLiteral(enrichedSnake.generation_config as Record<string, unknown>, "max_output_tokens"),
  ).toBe("9007199254740993");
  expect(stringifyExact(enrichedSnake)).toContain('"max_output_tokens":9007199254740993');
  expect((enrichedSnake.generation_config as Record<string, unknown>).thinking_config).toEqual({
    thinking_level: "MEDIUM",
  });

  expect(
    bodyForModel(
      {
        model: "MiniMax-M4:thinking",
        contents: [],
        generationConfig: { thinkingConfig: { thinkingBudget: 0 } },
      },
      "gemini",
      parsed,
    ),
  ).toEqual({
    model: "MiniMax-M4",
    contents: [],
    generationConfig: { thinkingConfig: { thinkingBudget: 0 } },
  });
  expect(
    bodyForModel(
      {
        model: "MiniMax-M4:thinking",
        contents: [],
        generationConfig: { maxOutputTokens: 128 },
        generation_config: { max_output_tokens: 128 },
      },
      "gemini",
      parsed,
    ),
  ).toEqual({
    model: "MiniMax-M4",
    contents: [],
    generationConfig: { maxOutputTokens: 128 },
    generation_config: { max_output_tokens: 128 },
  });

  expect(bodyForModel({ model: "MiniMax-M4:thinking", input: "Hi" }, "embeddings", parsed)).toEqual(
    {
      model: "MiniMax-M4",
      input: "Hi",
    },
  );
});

test.each([false, true])(
  "symptom: Gemini :thinking request dispatches without thinking parameters to an Anthropic adaptive upstream (stream=%s)",
  async (stream) => {
    const thought = "Plan three concise points.";
    const answer = "1. Unified API.";
    const upstream = stream
      ? sourceFrames([
          {
            type: "message_start",
            message: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: "vendor-adaptive",
              content: [],
              usage: { input_tokens: 5, output_tokens: 0 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: thought },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: answer },
          },
          { type: "content_block_stop", index: 1 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 8 },
          },
          { type: "message_stop" },
        ])
      : JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "vendor-adaptive",
          content: [
            { type: "thinking", thinking: thought },
            { type: "text", text: answer },
          ],
          stop_reason: "end_turn",
          usage: { input_tokens: 5, output_tokens: 8 },
        });
    const res = await invokeInference(upstream, {
      operation: "gemini",
      upstreamKind: "anthropic",
      upstreamModel: "vendor-adaptive",
      upstreamConfig: declarativeProviderConfigSchema.parse({
        base_dialect: "anthropic_messages",
        usage_dialect: "anthropic",
        stream_framing: "sse",
        auth: { scheme: "none" },
        endpoints: { gemini: { path: "/v1/messages" } },
        model_profiles: {
          "vendor-adaptive": {
            reasoning: {
              kind: "effort",
              adaptive: true,
              can_disable: false,
              values: ["low", "medium", "high"],
            },
          },
        },
      }) as DeclarativeProviderConfig,
      fields: {
        model: "test-chat:thinking",
        contents: [{ role: "user", parts: [{ text: "Hi" }] }],
      },
      stream,
    });

    expect(res.status, res.wire).toBe(200);
    expect(res.dispatchedBodies).toHaveLength(1);
    expect(JSON.parse(res.dispatchedBodies[0]!)).toMatchObject({
      model: "vendor-adaptive",
      output_config: { effort: "medium" },
      thinking: { type: "adaptive" },
    });
    expect(res.wire).toContain(thought);
    expect(res.wire).toContain(answer);
    expect(res.finalized).toEqual(["SETTLED"]);
  },
);

test("symptom: Responses :thinking request dispatches without reasoning parameters", async () => {
  const responsesUpstream = JSON.stringify({
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text: "answer" }] }],
    usage: { input_tokens: 5, output_tokens: 8 },
  });
  const passthrough = await invokeInference(responsesUpstream, {
    operation: "responses",
    upstreamKind: "openai",
    fields: { model: "test-chat:thinking", input: "Hi" },
  });
  expect(passthrough.status, passthrough.wire).toBe(200);
  expect(JSON.parse(passthrough.dispatchedBodies[0]!).reasoning).toEqual({ effort: "medium" });
  expect(passthrough.finalized).toEqual(["SETTLED"]);

  const chatUpstream = JSON.stringify({
    choices: [{ message: { role: "assistant", content: "answer" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 5, completion_tokens: 8 },
  });
  const converted = await invokeInference(chatUpstream, {
    operation: "responses",
    upstreamKind: "openai",
    overrides: { path_override: "/v1/chat/completions", upstream_protocol: "chat" },
    fields: { model: "test-chat:thinking", input: "Hi" },
  });
  expect(converted.status, converted.wire).toBe(200);
  expect(JSON.parse(converted.dispatchedBodies[0]!).reasoning_effort).toBe("medium");
  expect(converted.finalized).toEqual(["SETTLED"]);
});

test("symptom: Messages :thinking request drops reasoning when routing to a Chat upstream", async () => {
  const chatUpstream = JSON.stringify({
    choices: [{ message: { role: "assistant", content: "answer" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 5, completion_tokens: 8 },
  });
  const res = await invokeInference(chatUpstream, {
    operation: "messages",
    upstreamKind: "openai",
    fields: { model: "test-chat:thinking" },
  });
  expect(res.status, res.wire).toBe(200);
  expect(JSON.parse(res.dispatchedBodies[0]!).reasoning_effort).toBe("medium");
  expect(res.finalized).toEqual(["SETTLED"]);
});

test.each([true, false])(
  "symptom: hidden reasoning alone counts as delivered Messages output (fast=%s)",
  async (fast) => {
    for (const visible of [true, false]) {
      const wire = sourceFrames(
        [
          { choices: [{ delta: { reasoning_content: "private" } }] },
          ...(visible ? [{ choices: [{ delta: { content: "answer" } }] }] : []),
          {
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 5,
              completion_tokens: 8,
              completion_tokens_details: { reasoning_tokens: visible ? 3 : 8 },
            },
          },
        ],
        true,
      );
      const result = await invokeInference(wire, {
        operation: "messages",
        stream: true,
        fast,
        upstreamKind: "openai",
        upstreamConfig: {
          ...getBuiltinProvider("openai")!.provider_config,
          reasoning_field: "reasoning_content",
        },
        requestPolicy: { conversion_mode: "compat" },
        fields: { thinking: { type: "adaptive", display: "omitted" } },
      });
      expect(result.wire).not.toContain("private");
      if (visible) {
        expect(result.wire).toContain("answer");
        expect(result.finalized).toEqual(["SETTLED"]);
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
        expect(result.deliveryReviews).toMatchObject([
          { reason: "NO_OUTPUT", measured: { usage: { output_tokens: "8" } } },
        ]);
      }
    }
  },
);
