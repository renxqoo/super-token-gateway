import { expect, test } from "bun:test";
import { chat, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each([
  [
    "responses",
    { input: "hello" },
    "response.completed",
    {
      type: "response.completed",
      response: {
        id: "resp_empty",
        object: "response",
        status: "completed",
        output: [],
        usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 },
      },
    },
  ],
  [
    "gemini",
    { contents: [{ role: "user", parts: [{ text: "hello" }] }] },
    "",
    {
      promptFeedback: { blockReason: "SAFETY" },
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 0, totalTokenCount: 10 },
    },
  ],
] as const)(
  "symptom: a valid terminal-only %s stream is treated as truncated when a route has an attempt deadline",
  async (operation, fields, event, data) => {
    for (const [name, lineEnding] of [
      ["LF", "\n"],
      ["CRLF", "\r\n"],
      ["CR", "\r"],
    ]) {
      const terminal = `${event ? `event: ${event}${lineEnding}` : ""}data: ${JSON.stringify(data)}${lineEnding}${lineEnding}`;
      for (const attemptTimeoutMs of [undefined, 1_000]) {
        const response = await invokeInference(terminal, {
          operation,
          fields,
          stream: true,
          streamBody: true,
          ...(attemptTimeoutMs === undefined ? {} : { attemptTimeoutMs }),
        });
        expect(response.status, `${name}: ${response.wire}`).toBe(200);
        expect(response.wire).toContain(
          operation === "responses" ? "response.completed" : "SAFETY",
        );
        expect(response.dispatches).toBe(1);
        expect(response.finalized).toEqual(["UNKNOWN"]);
        expect(response.settledUsages).toEqual([]);
        expect(response.deliveryReviews).toMatchObject([
          { reason: "NO_OUTPUT", measured: { usage: { input_tokens: "10", output_tokens: "0" } } },
        ]);
      }
    }
  },
);

test.each([{ data: "AQID" }, { transcript: "spoken text" }])(
  "symptom: a typed Chat audio delta is lost when a later stream error retries another route",
  async (audio) => {
    const response = await invokeInference(
      sourceFrames([chat({ audio: { id: "sample", ...audio } }), { error: { code: "qa_retry" } }]),
      {
        stream: true,
        maxAttempts: 2,
        backupRequestPolicy: {},
        overrides: {
          error_rules: [{ path: "error.code", equals: "qa_retry", retry_kind: "retryable" }],
        },
      },
    );
    expect(response.status, response.wire).toBe(200);
    expect(response.wire).toContain(Object.values(audio)[0]!);
    expect(response.dispatches).toBe(1);
    expect(response.wire).toContain("upstream_error");
    expect(response.finalized).toEqual(["UNKNOWN"]);
  },
);

test.each([
  {
    delta: {
      tool_calls: [
        { index: 0, id: "call_1", type: "function", function: { name: "lookup", arguments: "{" } },
      ],
    },
    visible: false,
  },
  { delta: { content: "already rendered" }, visible: true },
])(
  "Chat converted to Responses, Messages and Gemini can fail over only before the converted output ($visible)",
  async ({ delta, visible }) => {
    for (const [operation, fields] of [
      [
        "responses",
        {
          input: "hello",
          tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
        },
      ],
      [
        "messages",
        {
          max_tokens: 16,
          messages: [{ role: "user", content: "hello" }],
          tools: [{ name: "lookup", input_schema: { type: "object" } }],
        },
      ],
      [
        "gemini",
        {
          contents: [{ role: "user", parts: [{ text: "hello" }] }],
          tools: [{ functionDeclarations: [{ name: "lookup", parameters: { type: "OBJECT" } }] }],
        },
      ],
    ] as const) {
      const response = await invokeInference(
        sourceFrames([chat(delta), { error: { code: "qa_retry" } }]),
        {
          operation,
          fields,
          stream: true,
          maxAttempts: 2,
          backupRequestPolicy: {},
          upstreamConfig: {
            base_dialect: "openai_chat",
            usage_dialect: "openai",
            auth: { scheme: "none" },
            endpoints: { default: { path: "/v1/chat/completions" } },
          },
          overrides: {
            error_rules: [{ path: "error.code", equals: "qa_retry", retry_kind: "retryable" }],
          },
        },
      );
      expect(response.status, `${operation}: ${response.wire}`).toBe(visible ? 200 : 502);
      expect(response.dispatches).toBe(visible ? 1 : 2);
      expect(response.wire.includes("already rendered")).toBe(visible);
    }
  },
);

test("symptom: a Chat finish reason without DONE lets a truncated empty stream commit HTTP success", async () => {
  const finish = sourceFrames([
    { ...chat({}, "stop"), usage: { prompt_tokens: 10, completion_tokens: 0 } },
  ]);
  for (const complete of [false, true]) {
    const response = await invokeInference(finish + (complete ? "data: [DONE]\n\n" : ""), {
      stream: true,
      streamBody: true,
      attemptTimeoutMs: 1_000,
    });
    expect(response.status, response.wire).toBe(complete ? 200 : 502);
    expect(response.finalized).toEqual(["UNKNOWN"]);
    expect(response.settledUsages).toEqual([]);
    if (complete)
      expect(response.deliveryReviews).toMatchObject([
        { reason: "NO_OUTPUT", measured: { usage: { input_tokens: "10", output_tokens: "0" } } },
      ]);
  }
});

test.each(["[]", "null"])(
  "symptom: a Responses terminal event with %s commits HTTP success before validation",
  async (data) => {
    const response = await invokeInference(`event: response.completed\ndata: ${data}\n\n`, {
      operation: "responses",
      fields: { input: "hello" },
      stream: true,
      streamBody: true,
      attemptTimeoutMs: 1_000,
    });
    expect(response.status, response.wire).toBe(502);
    expect(response.finalized).toEqual(["UNKNOWN"]);
  },
);

test.each(["metadata", "audio", "text"] as const)(
  "a retry result from the WASM hook can switch routes only before its first business output (%s)",
  async (prefix) => {
    const result = await invokeInference(sourceFrames([{ step: prefix }, { step: "retry" }]), {
      stream: true,
      maxAttempts: 2,
      backupRequestPolicy: {},
      wasmStreamEvent(data) {
        switch ((JSON.parse(data) as { step: string }).step) {
          case "retry":
            return { retry_kind: "retryable", error_message: "fixture temporary rejection" };
          case "text":
            return { chunks: [chat({ content: "visible" })] };
          case "audio":
            return { chunks: [chat({ audio: { id: "sample", data: "AQID" } })] };
          default:
            return { state: "fixture metadata", chunks: [chat({ role: "assistant" })] };
        }
      },
    });
    expect(result.status, result.wire).toBe(prefix === "metadata" ? 502 : 200);
    expect(result.dispatches).toBe(prefix === "metadata" ? 2 : 1);
    if (prefix !== "metadata") {
      expect(result.wire).toContain(prefix === "audio" ? "AQID" : "visible");
      expect(result.finalized).toEqual(["UNKNOWN"]);
    }
  },
);

test("symptom: a raw DONE frame ignored by WASM prevents retry on the next frame", async () => {
  for (const lineEnding of ["\n", "\r\n", "\r"]) {
    const result = await invokeInference(
      ["data: [DONE]", "", "data: temporary", "", ""].join(lineEnding),
      {
        stream: true,
        maxAttempts: 2,
        backupRequestPolicy: {},
        wasmStreamEvent(data) {
          return data === "[DONE]"
            ? { state: "seen", chunks: [] }
            : { retry_kind: "retryable", error_message: "fixture temporary rejection" };
        },
      },
    );
    expect(result.status, result.wire).toBe(502);
    expect(result.dispatches).toBe(2);
  }
});

test.each([
  { audio: { data: "AQID" } },
  { audio: { transcript: "spoken" } },
  { reasoning_content: "thinking" },
])(
  "symptom: visible WASM audio or reasoning still expires under the first-content deadline",
  async (delta) => {
    const result = await invokeInference("data: audio\n\n", {
      stream: true,
      fast: true,
      streamBody: true,
      streamBodyEnd: "stall",
      attemptTimeoutMs: 100,
      configOverrides: { streamIdleTimeoutMs: 500, streamMaxDurationMs: 275 },
      wasmStreamEvent: () => ({ chunks: [chat(delta)] }),
    });
    expect(result.status, result.wire).toBe(200);
    expect(result.wire).toContain('"code":"stream_interrupted"');
    expect(result.wire).not.toContain("first-content deadline");
  },
);

test.each(["chat", "responses"] as const)(
  "configured Chat reasoning reserves the $operation stream before a later retryable error",
  async (operation) => {
    const reasoning = "reasoning from configured field";
    const result = await invokeInference(
      sourceFrames([chat({ custom_reasoning: reasoning }), { error: { code: "qa_retry" } }]),
      {
        operation,
        ...(operation === "responses" ? { fields: { input: "hello" } } : {}),
        stream: true,
        maxAttempts: 2,
        backupRequestPolicy: {},
        upstreamConfig: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "none" },
          endpoints: { default: { path: "/v1/chat/completions" } },
          reasoning_field: "custom_reasoning",
        },
        overrides: {
          error_rules: [{ path: "error.code", equals: "qa_retry", retry_kind: "retryable" }],
        },
      },
    );
    expect(result.status, result.wire).toBe(200);
    expect(result.dispatches).toBe(1);
    expect(result.wire).toContain(reasoning);
    expect(result.finalized).toEqual(["UNKNOWN"]);
  },
);

test("symptom: a legitimate WASM output batch is rejected as excessive prelude metadata", async () => {
  for (const [length, count] of [
    [250_000, 4],
    [300_000, 4],
    [400_000, 3],
  ] as const) {
    const content = "a".repeat(length);
    const result = await invokeInference("data: large\n\ndata: complete\n\n", {
      stream: true,
      modelMaxOutputTokens: 450_000,
      fields: { max_tokens: 450_000 },
      wasmStreamEvent(data) {
        return data === "large"
          ? { chunks: Array.from({ length: count }, () => chat({ content })) }
          : {
              chunks: [chat({}, "stop")],
              done: true,
              usage: { input_tokens: "10", output_tokens: "400000" },
            };
      },
    });
    expect(result.status, `${count} chunks of ${length} bytes`).toBe(200);
    expect(result.wire.split(content)).toHaveLength(count + 1);
    expect(result.finalized).toEqual(["SETTLED"]);
  }
});

test.each([
  {
    operation: "responses",
    fields: { input: "hello" },
    prefix: {
      type: "response.output_text.done",
      output_index: 0,
      content_index: 0,
      text: "snapshot business output",
    },
    terminal: {
      type: "response.completed",
      response: {
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "snapshot business output" }],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
      },
    },
    output: "snapshot business output",
  },
  {
    operation: "gemini",
    fields: { contents: [{ role: "user", parts: [{ text: "hello" }] }] },
    prefix: {
      candidates: [
        {
          content: {
            role: "model",
            parts: [{ inlineData: { mimeType: "audio/wav", data: "AQID" } }],
          },
        },
      ],
    },
    terminal: {
      candidates: [{ finishReason: "STOP" }],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 3,
        candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 3 }],
      },
    },
    output: "AQID",
  },
] as const)(
  "a $operation output snapshot or audio prevents a retry on a later stream error",
  async ({ operation, fields, prefix, terminal, output }) => {
    for (const complete of [true, false]) {
      const result = await invokeInference(
        sourceFrames([prefix, complete ? terminal : { error: { code: "qa_retry" } }]),
        {
          operation,
          fields,
          stream: true,
          maxAttempts: 2,
          backupRequestPolicy: {},
          overrides: {
            error_rules: [{ path: "error.code", equals: "qa_retry", retry_kind: "retryable" }],
          },
        },
      );
      expect(result.status, result.wire).toBe(200);
      expect(result.dispatches).toBe(1);
      expect(result.wire).toContain(output);
      expect(result.finalized).toEqual(complete ? ["SETTLED"] : ["UNKNOWN"]);
    }
  },
);

test.each([true, false])(
  "completion streams with only usage still debit the customer (buffered=%s)",
  async (fast) => {
    for (const text of ["ok", ""]) {
      const result = await invokeInference(
        sourceFrames(
          [
            { choices: [{ index: 0, text, finish_reason: "stop" }] },
            {
              choices: [],
              usage: {
                prompt_tokens: 10,
                completion_tokens: text ? 1 : 0,
                total_tokens: text ? 11 : 10,
              },
            },
          ],
          true,
        ),
        { operation: "completions", fields: { prompt: "hi", max_tokens: 10 }, stream: true, fast },
      );
      expect(result.status, result.wire).toBe(200);
      expect(result.finalized).toEqual([text ? "SETTLED" : "UNKNOWN"]);
      if (!text)
        expect(result.deliveryReviews).toMatchObject([
          { reason: "NO_OUTPUT", measured: { usage: { input_tokens: "10", output_tokens: "0" } } },
        ]);
      else expect(result.settledUsages).toEqual([{ input_tokens: "10", output_tokens: "1" }]);
    }
  },
);
