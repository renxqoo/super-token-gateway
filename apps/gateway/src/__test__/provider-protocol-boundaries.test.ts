import { expect, test } from "bun:test";
import {
  chat,
  chatUsage,
  gemini,
  geminiFields,
  jsonFrames,
  sourceFrames,
} from "./conversation-moderation-fixture.ts";
import { invokeInference, jsonBody, messagesOkBody } from "./proxy-response-harness.ts";

test.each(["strict", "compat"] as const)(
  "symptom: Messages eager tool calls are rejected or buffered by a Chat route in %s mode",
  async (conversion_mode) => {
    const pieces = ['{"note":"', '雪"}'];
    const wire = sourceFrames(
      [
        chat({
          tool_calls: [
            { index: 0, id: "c1", type: "function", function: { name: "read", arguments: "" } },
          ],
        }),
        ...pieces.map((args) =>
          chat({ tool_calls: [{ index: 0, function: { arguments: args } }] }),
        ),
        { ...chat({}, "tool_calls"), usage: chatUsage },
      ],
      true,
    );
    const tool = { name: "read", input_schema: { type: "object" }, eager_input_streaming: true };
    const invoke = (cache: boolean) =>
      invokeInference(wire, {
        stream: true,
        operation: "messages",
        upstreamKind: "deepseek",
        requestPolicy: { conversion_mode },
        fields: {
          max_tokens: 32,
          tools: [cache ? { ...tool, cache_control: { type: "ephemeral" } } : tool],
        },
      });
    const res = await invoke(conversion_mode === "compat");
    expect(res.status, res.wire).toBe(200);
    expect(res.responseHeaders.get("x-gateway-dropped-fields")).toBe(
      conversion_mode === "compat" ? "tools.cache_control" : null,
    );
    expect(res.dispatchedBodies[0]).not.toContain("eager_input_streaming");
    const frames = jsonFrames(res.wire);
    expect(frames.filter((f) => f.type === "content_block_start")).toMatchObject([
      { index: 0, content_block: { type: "tool_use", id: "c1", name: "read" } },
    ]);
    expect(
      frames.filter((f) => f.delta?.type === "input_json_delta").map((f) => f.delta.partial_json),
    ).toEqual(pieces);
    expect(frames.at(-2)?.delta.stop_reason).toBe("tool_use");
    expect(res.finalized).toEqual(["SETTLED"]);
    if (conversion_mode === "strict") {
      const denied = await invoke(true);
      expect(denied.status).toBe(422);
      expect(denied.wire).toContain("cache_control");
      expect([denied.dispatches, denied.holds]).toEqual([0, 0]);
    }
  },
);

const dshInventory = {
  version: 1,
  packages: [{ name: "@deepseek-ai/dsh-agent", version: "0.2.3a3" }, { name: "local-fixture" }],
};

test.each([
  { mode: "off", thinking: { type: "disabled" }, effort: undefined, reasoning: undefined },
  {
    mode: "default high",
    thinking: { type: "enabled" },
    effort: "high",
    reasoning: "Use the private location",
  },
])(
  "symptom: official DSH cannot round-trip a Messages-to-DeepSeek tool call ($mode)",
  async ({ thinking, effort, reasoning }) => {
    const call = {
      id: "call_lookup",
      type: "function",
      function: { name: "lookup", arguments: '{"city":"Paris"}' },
    };
    const usage = {
      prompt_tokens: 10,
      completion_tokens: 5,
      prompt_cache_hit_tokens: 3,
      prompt_cache_miss_tokens: 7,
    };
    const question = { role: "user", content: [{ type: "text", text: "Look up the weather." }] };
    const options = {
      operation: "messages",
      upstreamKind: "deepseek",
      upstreamModel: "deepseek-flash",
    } as const;
    const fields = {
      max_tokens: 40,
      dsh_plugin_packages: dshInventory,
      thinking,
      ...(effort && { output_config: { effort } }),
      tools: [
        {
          name: "lookup",
          input_schema: { type: "object", properties: { city: { type: "string" } } },
        },
      ],
    };
    const toolReply = sourceFrames(
      [
        chat({ role: "assistant" }),
        ...(reasoning ? [chat({ reasoning_content: reasoning })] : []),
        chat({ tool_calls: [{ index: 0, ...call }] }),
        chat({}, "tool_calls"),
        { ...chat({}), choices: [], usage },
      ],
      true,
    );
    const first = await invokeInference(toolReply, {
      ...options,
      stream: true,
      fields: { ...fields, messages: [question] },
    });
    expect(first.status, first.wire).toBe(200);
    expect(first.responseHeaders.get("x-gateway-dropped-fields")).toBe("dsh_plugin_packages");
    const firstRequest = JSON.parse(first.dispatchedBodies[0]!);
    expect(firstRequest.model).toBe("deepseek-flash");
    if (effort) {
      expect(firstRequest.reasoning_effort).toBe(effort);
      expect(firstRequest).not.toHaveProperty("thinking");
    } else {
      expect(firstRequest.thinking).toEqual(thinking);
    }
    expect(firstRequest).not.toHaveProperty("dsh_plugin_packages");
    const frames = jsonFrames(first.wire);
    const receivedReasoning = frames
      .filter((frame) => frame.delta?.type === "thinking_delta")
      .map((frame) => frame.delta.thinking)
      .join("");
    expect(receivedReasoning).toBe(reasoning ?? "");
    const input = frames.find((frame) => frame.delta?.type === "input_json_delta")?.delta
      .partial_json;
    expect(JSON.parse(input)).toEqual({ city: "Paris" });
    const tool = frames.find((frame) => frame.content_block?.type === "tool_use")?.content_block;
    expect(tool).toMatchObject({ id: "call_lookup", name: "lookup" });
    expect(frames.at(-1)?.type).toBe("message_stop");
    expect(first.settledUsages).toEqual([
      { input_tokens: "7", cached_input_tokens: "3", output_tokens: "5" },
    ]);

    const followup = await invokeInference(
      JSON.stringify({
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Sunny in Paris." },
            finish_reason: "stop",
          },
        ],
        usage,
      }),
      {
        ...options,
        ...(reasoning && {
          outputPolicy: "on_request" as const,
          transformStreamContent: (text: string) => text.replace("private", "approved"),
        }),
        fields: {
          ...fields,
          messages: [
            question,
            {
              role: "assistant",
              content: [
                ...(receivedReasoning ? [{ type: "thinking", thinking: receivedReasoning }] : []),
                { ...tool, input: JSON.parse(input) },
              ],
            },
            {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: tool.id, content: "Sunny" }],
            },
          ],
        },
      },
    );
    expect(followup.status, followup.wire).toBe(200);
    const followupRequest = JSON.parse(followup.dispatchedBodies[0]!);
    expect(followupRequest.messages.slice(-2)).toEqual([
      {
        role: "assistant",
        content: null,
        ...(reasoning && { reasoning_content: "Use the approved location" }),
        tool_calls: [call],
      },
      { role: "tool", tool_call_id: "call_lookup", content: "Sunny" },
    ]);
    expect(JSON.parse(followup.wire).content).toEqual([{ type: "text", text: "Sunny in Paris." }]);
    expect(followup.settledUsages).toEqual(first.settledUsages);
  },
);

test("native Messages forwards the DSH inventory unchanged", async () => {
  const result = await invokeInference(messagesOkBody, {
    operation: "messages",
    fields: { dsh_plugin_packages: dshInventory, max_tokens: 40 },
  });
  expect(result.status, result.wire).toBe(200);
  expect(JSON.parse(result.dispatchedBodies[0]!).dsh_plugin_packages).toEqual(dshInventory);
  expect(result.responseHeaders.has("x-gateway-dropped-fields")).toBe(false);
});

test.each([
  { fields: { dsh_plugin_packages: { version: 2, packages: [] } }, field: "dsh_plugin_packages" },
  {
    fields: {
      dsh_plugin_packages: {
        version: 1,
        packages: [{ name: "example", instructions: "extra semantics" }],
      },
    },
    field: "dsh_plugin_packages",
  },
  {
    fields: { dsh_plugin_packages: dshInventory, unsupported_field: true },
    field: "unsupported_field",
  },
])(
  "DSH compatibility rejects unsupported request field $field before dispatch or hold",
  async ({ fields, field }) => {
    const result = await invokeInference(jsonBody, {
      operation: "messages",
      upstreamKind: "deepseek",
      upstreamModel: "deepseek-flash",
      fields: { max_tokens: 40, ...fields },
    });
    expect(result.status).toBe(422);
    expect(JSON.parse(result.wire).error).toMatchObject({
      code: "conversion_loss",
      message: expect.stringContaining(field),
    });
    expect(result.dispatches).toBe(0);
    expect(result.holds).toBe(0);
  },
);

const enabledThinking = {
  thinking: { type: "enabled" },
  output_config: { effort: "high" },
};

test.each([
  {
    condition: "different provider",
    upstreamKind: "openai" as const,
    fields: { dsh_plugin_packages: dshInventory },
    field: "dsh_plugin_packages",
  },
  {
    condition: "explicit budget",
    upstreamKind: "deepseek" as const,
    fields: {
      dsh_plugin_packages: dshInventory,
      ...enabledThinking,
      thinking: { type: "enabled", budget_tokens: 1024 },
    },
    field: "thinking.budget_tokens",
  },
  {
    condition: "no inventory",
    upstreamKind: "deepseek" as const,
    fields: enabledThinking,
    field: "thinking.budget_tokens",
  },
  {
    condition: "signed history",
    upstreamKind: "deepseek" as const,
    fields: {
      dsh_plugin_packages: dshInventory,
      ...enabledThinking,
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Review location", signature: "opaque_signature" },
            { type: "text", text: "Hello" },
          ],
        },
        { role: "user", content: "Follow up" },
      ],
    },
    field: "reasoning_history",
  },
  {
    condition: "history after text",
    upstreamKind: "deepseek" as const,
    fields: {
      dsh_plugin_packages: dshInventory,
      ...enabledThinking,
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Hello" },
            { type: "thinking", thinking: "Review location" },
          ],
        },
        { role: "user", content: "Follow up" },
      ],
    },
    field: "reasoning_history",
  },
])(
  "DSH thinking keeps strict conversion for $condition ($field)",
  async ({ upstreamKind, fields, field }) => {
    const result = await invokeInference(jsonBody, {
      operation: "messages",
      upstreamKind,
      upstreamModel: "deepseek-flash",
      fields: { max_tokens: 40, ...fields },
    });
    expect(result.status).toBe(422);
    expect(JSON.parse(result.wire).error).toMatchObject({
      code: "conversion_loss",
      message: expect.stringContaining(field),
    });
    expect(result.dispatches).toBe(0);
    expect(result.holds).toBe(0);
  },
);

test.each([
  { mode: "unary", stream: false, fast: false },
  { mode: "realtime SSE", stream: true, fast: false },
  { mode: "buffered SSE", stream: true, fast: true },
])(
  "symptom: Gemini $mode silently drops an image carrying a thought signature",
  async ({ stream, fast }) => {
    const image = { inlineData: { mimeType: "image/png", data: "aQ==" }, thoughtSignature: "c2ln" };
    const upstream = gemini([{ text: "Image attached" }, image], "STOP");
    const wire = stream ? sourceFrames([upstream]) : JSON.stringify(upstream);
    const native = await invokeInference(wire, {
      upstreamKind: "gemini",
      operation: "gemini",
      fields: geminiFields,
      stream,
      fast,
    });
    expect(native.status, native.wire).toBe(200);
    const nativeReply = stream ? jsonFrames(native.wire)[0] : JSON.parse(native.wire);
    expect(nativeReply.candidates[0].content.parts).toEqual([{ text: "Image attached" }, image]);
    expect(native.finalized).toEqual(["SETTLED"]);

    const converted = await invokeInference(wire, { upstreamKind: "gemini", stream, fast });
    expect(converted.status, converted.wire).toBe(stream ? 200 : 502);
    const error = stream
      ? jsonFrames(converted.wire).at(-1)?.error
      : JSON.parse(converted.wire).error;
    expect(error).toMatchObject({ code: "conversion_loss" });
    expect(converted.wire).not.toContain("[DONE]");
    expect(converted.finalized).toEqual(["UNKNOWN"]);
  },
);

test.each([
  { mode: "realtime/default", fast: false, includeUsage: undefined },
  { mode: "realtime/false", fast: false, includeUsage: false },
  { mode: "realtime/true", fast: false, includeUsage: true },
  { mode: "buffered/default", fast: true, includeUsage: undefined },
  { mode: "buffered/false", fast: true, includeUsage: false },
  { mode: "buffered/true", fast: true, includeUsage: true },
])(
  "symptom: native Chat ($mode) leaks the gateway's forced upstream usage option to the client",
  async ({ fast, includeUsage }) => {
    const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
    const wire = sourceFrames(
      [
        { ...chat({ role: "assistant" }), usage: null },
        { ...chat({ content: "Forecast" }), usage: null },
        { ...chat({}, "stop"), usage: null },
        { ...chat({}), choices: [], usage },
      ],
      true,
    );
    const result = await invokeInference(wire, {
      stream: true,
      fast,
      fields: includeUsage === undefined ? {} : { stream_options: { include_usage: includeUsage } },
    });
    expect(result.status, result.wire).toBe(200);
    expect(JSON.parse(result.dispatchedBodies[0]!).stream_options).toEqual({ include_usage: true });
    const frames = jsonFrames(result.wire);
    expect(
      frames
        .flatMap((frame) =>
          frame.choices.map(
            (choice: { delta: { content?: string } }) => choice.delta.content ?? "",
          ),
        )
        .join(""),
    ).toBe("Forecast");
    expect(frames.filter((frame) => frame.usage).map((frame) => frame.usage)).toEqual(
      includeUsage ? [usage] : [],
    );
    const textChunks = frames.filter((frame) => frame.choices.length > 0);
    expect(
      textChunks.every((frame) =>
        includeUsage ? frame.usage === null : !Object.hasOwn(frame, "usage"),
      ),
    ).toBe(true);
    expect(result.wire.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "3" }]);
  },
);

test("symptom: a native Chat finish chunk leaks co-located usage when the client declines it", async () => {
  const usage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
  const wire = sourceFrames([chat({ content: "Done" }), { ...chat({}, "stop"), usage }], true);
  const result = await invokeInference(wire, {
    stream: true,
    fields: { stream_options: { include_usage: false } },
  });
  expect(result.status).toBe(200);
  const frames = jsonFrames(result.wire);
  const finish = frames.find((frame) => frame.choices[0]?.finish_reason === "stop");
  expect(finish).toBeDefined();
  expect(finish).not.toHaveProperty("usage");
  expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "3" }]);
});

test("Gemini signature-only stream metadata leaves following text and completion intact", async () => {
  const upstream = gemini([{ thoughtSignature: "c2ln" }, { text: "Answer from Gemini" }], "STOP");
  const result = await invokeInference(sourceFrames([upstream]), {
    upstreamKind: "gemini",
    stream: true,
  });
  expect(result.status).toBe(200);
  expect(result.wire).toContain("Answer from Gemini");
  expect(result.wire.trimEnd().endsWith("data: [DONE]")).toBe(true);
  expect(result.settledUsages).toEqual([{ input_tokens: "11", output_tokens: "8" }]);
});
