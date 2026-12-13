import {
  chat,
  chatUsage,
  jsonFrames,
  options,
  sourceFrames,
  usage,
} from "./conversation-moderation-fixture.ts";
import { expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import type { AdapterOverrides } from "@gateway/ledger";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test("unary post-dispatch client disconnect preserves cost for review within grace window and returns 499", async () => {
  const response = await invokeInference(jsonBody, { cancel: true, delayMs: 25 });
  expect({ status: response.status, finalized: response.finalized }, response.wire).toEqual({
    status: 499,
    finalized: ["UNKNOWN"],
  });
  expect(response.settledUsages).toEqual([]);
  expect(response.deliveryReviews[0]).toMatchObject({
    reason: "NO_OUTPUT",
    measured: { usage: { input_tokens: "3", output_tokens: "2" } },
  });
  expect(response.transportCancelled).toBe(false);
});

test("symptom: a buffered response settles after the client disconnects when grace is disabled or exceeded", async () => {
  const disabled = await invokeInference(jsonBody, {
    cancel: true,
    configOverrides: { unaryClientAbortGraceMs: 0 },
  });
  expect({ status: disabled.status, finalized: disabled.finalized }, disabled.wire).toEqual({
    status: 499,
    finalized: ["UNKNOWN"],
  });
  expect(JSON.parse(disabled.wire)).toMatchObject({ error: { code: "client_aborted" } });
  expect(disabled.transportCancelled).toBe(true);

  const expired = await invokeInference(jsonBody, {
    cancel: true,
    delayMs: 80,
    configOverrides: { unaryClientAbortGraceMs: 15 },
  });
  expect({ status: expired.status, finalized: expired.finalized }, expired.wire).toEqual({
    status: 499,
    finalized: ["UNKNOWN"],
  });
  expect(expired.transportCancelled).toBe(true);

  const preDispatch = await invokeInference(jsonBody, { cancelBeforeDispatch: true });
  expect(preDispatch.dispatches).toBe(0);
  expect(preDispatch.status).toBe(499);
  expect(preDispatch.finalized).toEqual(["RELEASED"]);
});

test("symptom: a charged JSON response passes an upstream BOM to strict clients", async () => {
  const response = await invokeInference(`\uFEFF${jsonBody}`);
  expect(response.status, response.wire).toBe(200);
  expect(response.finalized).toEqual(["SETTLED"]);
  expect(JSON.parse(response.wire)).toMatchObject({
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  });
});

test.each(["one chunk", "split before first frame ends", "split after first frame", "buffered"])(
  "property: an early valid SSE frame survives a larger transport read (%s)",
  async (partition) => {
    const head = Buffer.from(sourceFrames([chat({ content: "kept" })]));
    const tail = Buffer.from(
      (": " + "x".repeat(384 * 1024) + "\n\n").repeat(3) +
        sourceFrames([{ ...chat({}, "stop"), usage: chatUsage }], true),
    );
    const bytes = Buffer.concat([head, tail]);
    const split = partition === "split before first frame ends" ? head.length - 1 : head.length;
    const streamChunks =
      partition === "one chunk" ? [bytes] : [bytes.subarray(0, split), bytes.subarray(split)];
    const response = await invokeInference(bytes.toString(), {
      stream: true,
      fast: partition === "buffered",
      streamChunks,
      overrides: {
        error_rules: [{ path: "error.code", equals: "quota", retry_kind: "rate_limit" }],
      },
    });
    expect(response.status).toBe(200);
    expect(response.wire).toContain('"content":"kept"');
    expect(response.wire.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(response.finalized).toEqual(["SETTLED"]);
  },
);

test.each(["buffered", "single-read", "event-boundaries", "split-utf8"])(
  "Chat preserves every complete text delta before the provider error across %s framing",
  async (framing) => {
    const text = ["one界", "two", "three", "four", "five"];
    for (const length of [1, 3, 5]) {
      const prefix = text.slice(0, length);
      const parts = prefix.map((content) => sourceFrames([chat({ content })]));
      for (const success of [false, true]) {
        const termination = success
          ? sourceFrames([{ ...chat({}, "stop"), usage: chatUsage }], true)
          : 'event: error\ndata: {"error":{"message":"Provider failed"}}\n\n';
        const body = parts.join("") + termination;
        const bytes = Buffer.from(body);
        const split = bytes.indexOf("界") + 1;
        const chunks =
          framing === "event-boundaries"
            ? [...parts, termination].map((part) => Buffer.from(part))
            : framing === "split-utf8"
              ? [bytes.subarray(0, split), bytes.subarray(split)]
              : undefined;
        const result = await invokeInference(body, {
          ...options,
          fast: framing === "buffered",
          ...(chunks ? { streamChunks: chunks } : {}),
        });
        expect(result.status, result.wire).toBe(200);
        const events = jsonFrames(result.wire).map(
          (frame) =>
            frame.error?.code ?? frame.choices[0].delta.content ?? frame.choices[0].finish_reason,
        );
        expect(events).toEqual([...prefix, success ? "stop" : "upstream_error"]);
        expect(result.finalized).toEqual([success ? "SETTLED" : "UNKNOWN"]);
        expect(result.settledUsages).toEqual(success ? [usage] : []);
        expect(result.wire.includes("data: [DONE]")).toBe(success);
      }
    }
  },
);

test("fast-buffered SSE settles exact usage and returns complete SSE frames", async () => {
  const sseBody =
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"}}]}\n\n' +
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n' +
    "data: [DONE]\n\n";
  const response = await invokeInference(sseBody, { stream: true, fast: true });
  expect(response.status, response.wire).toBe(200);
  expect(response.finalized).toEqual(["SETTLED"]);
  expect(response.wire).toContain('"content":"hello"');
  expect(response.wire).toContain("data: [DONE]\n\n");
});

test("fast-buffered SSE settles via plaintext estimate on incomplete trailing frame with output and stays unknown when disabled or zero output", async () => {
  const sseBody =
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"partial answer text"}}]}\n\n' +
    'data: {"truncated":true';
  const estimated = await invokeInference(sseBody, { stream: true, fast: true });
  expect(estimated.status, estimated.wire).toBe(200);
  expect(estimated.finalized).toEqual(["SETTLED"]);
  expect(Number(estimated.settledUsages[0]?.output_tokens)).toBe(5);
  expect(estimated.wire).toContain('"content":"partial answer text"');
  expect(estimated.wire).toContain("stream_interrupted");
  expect(estimated.wire).not.toContain("data: [DONE]");

  const strict = await invokeInference(sseBody, {
    stream: true,
    fast: true,
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(strict.status, strict.wire).toBe(200);
  expect(strict.finalized).toEqual(["UNKNOWN"]);
  expect(strict.wire).toContain("stream_interrupted");

  const zeroOutput = await invokeInference(
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"role":"assistant"}}]}\n\n' +
      'data: {"truncated":true',
    { stream: true, fast: true },
  );
  expect(zeroOutput.status, zeroOutput.wire).toBe(200);
  expect(zeroOutput.finalized).toEqual(["UNKNOWN"]);
  expect(zeroOutput.wire).toContain("stream_interrupted");
});

test("fast-buffered SSE settles via plaintext estimate when usage metadata is missing and stays unknown when disabled", async () => {
  const sseBody =
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"answer"}}]}\n\n' +
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
    "data: [DONE]\n\n";
  const estimated = await invokeInference(sseBody, { stream: true, fast: true });
  expect(estimated.status, estimated.wire).toBe(200);
  expect(estimated.finalized).toEqual(["SETTLED"]);
  expect(Number(estimated.settledUsages[0]?.input_tokens)).toBeGreaterThan(0);
  expect(Number(estimated.settledUsages[0]?.output_tokens)).toBe(2);
  expect(estimated.estimatedStreamSettlements).toBe(1);
  expect(estimated.wire).toContain('"content":"answer"');
  expect(estimated.wire).toContain("data: [DONE]\n\n");

  const strict = await invokeInference(sseBody, {
    stream: true,
    fast: true,
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(strict.status, strict.wire).toBe(200);
  expect(strict.finalized).toEqual(["UNKNOWN"]);
  expect(strict.wire).toContain('"content":"answer"');
  expect(strict.wire).toContain("invalid_upstream_usage");
  expect(strict.wire).not.toContain("data: [DONE]");
});

test.each([
  { operation: "chat" as const, fields: { n: 2 }, code: "billing_ceiling" },
  {
    operation: "completions" as const,
    fields: { prompt: ["a", "b"], best_of: 2 },
    code: "billing_ceiling",
  },
  {
    operation: "gemini" as const,
    fields: { contents: [{ parts: [{ text: "Hi" }] }], generationConfig: { candidateCount: 2 } },
    code: "billing_ceiling",
  },
  {
    operation: "responses" as const,
    fields: { input: "Hi", previous_response_id: "resp_previous" },
    code: "unmetered_context",
  },
  {
    operation: "responses" as const,
    fields: { input: [{ type: "item_reference", id: "item_old" }] },
    code: "unmetered_context",
  },
  {
    operation: "gemini" as const,
    fields: { contents: [{ parts: [{ text: "Hi" }] }], cachedContent: "cachedContents/existing" },
    code: "unmetered_context",
  },
  {
    operation: "responses" as const,
    fields: { input: "Hi", tools: [{ type: "shell", environment: { type: "container_auto" } }] },
    code: "unmetered_tool",
  },
])(
  "symptom: $operation forwards an unbounded request ($fields)",
  async ({ operation, fields, code }) => {
    const response = await invokeInference(jsonBody, { operation, fields });
    expect(response.dispatches, response.wire).toBe(0);
    expect(response.status, response.wire).toBe(422);
    expect(JSON.parse(response.wire)).toMatchObject({
      error: operation === "gemini" ? { gateway_code: code } : { code },
    });
    expect(response.finalized).not.toContain("SETTLED");
  },
);

test.each(["original", "transformed", "both"])(
  "property: an unpriced hosted tool is rejected before any hold regardless of origin %s",
  async (origin) => {
    const response = await invokeInference(jsonBody, {
      fields: origin === "transformed" ? {} : { web_search_options: {} },
      overrides:
        origin === "original"
          ? {}
          : {
              request_transforms: [{ op: "force_set", path: "web_search_options", value: {} }],
            },
    });
    expect(response.dispatches, response.wire).toBe(0);
    expect(response.status, response.wire).toBe(422);
    expect(JSON.parse(response.wire)).toMatchObject({ error: { code: "unmetered_tool" } });
    expect(response.holds).toBe(0);
    expect(response.finalized).toEqual([]);
  },
);

test("symptom: strict JSON billing settles when the provider omits metered output tokens", async () => {
  const response = await invokeInference(jsonBody.replace(',"completion_tokens":2', ""), {
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(response.status, response.wire).toBe(502);
  expect(response.finalized).toEqual(["UNKNOWN"]);
  expect(JSON.parse(response.wire)).toMatchObject({ error: { code: "invalid_upstream_usage" } });
});

const chatStreamUsageCases: {
  fast: boolean;
  opening: string;
  overrides: AdapterOverrides;
  evidence: string;
}[] = [
  { fast: false, opening: "", overrides: {}, evidence: "missing" },
  {
    fast: true,
    opening: '"usage":{"prompt_tokens":3,"completion_tokens":1}',
    overrides: {},
    evidence: "stale native",
  },
  {
    fast: true,
    opening: '"meter":{"output":1}',
    overrides: {
      usage_aliases: [{ target: "output_tokens", source_path: "meter.output" }],
    },
    evidence: "stale mapped",
  },
];
test.each(chatStreamUsageCases)(
  "symptom: Chat SSE strips $evidence output usage in strict mode and estimates plaintext instead of stale counts by default",
  async ({ fast, opening, overrides }) => {
    const streamPayload =
      (opening
        ? `data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"beginning"}}],${opening}}\n\n`
        : "") +
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3}}\n\n' +
      "data: [DONE]\n\n";
    const strict = await invokeInference(streamPayload, {
      stream: true,
      fast,
      overrides,
      configOverrides: { streamEstimatedSettlement: false },
    });
    expect(strict.status, strict.wire).toBe(200);
    expect(strict.finalized).toEqual(["UNKNOWN"]);
    expect(strict.wire).toContain("invalid_upstream_usage");
    expect(strict.wire).not.toContain("data: [DONE]");

    const estimated = await invokeInference(streamPayload, { stream: true, fast, overrides });
    expect(estimated.status, estimated.wire).toBe(200);
    expect(estimated.finalized).toEqual(["SETTLED"]);
    expect(estimated.settledUsages[0]?.input_tokens).toBe("3");
    expect(Number(estimated.settledUsages[0]?.output_tokens)).toBe(opening ? 4 : 2);
    expect(estimated.wire).toContain("data: [DONE]");
  },
);

test("an empty single choice with explicit zero output retains provider usage for review", async () => {
  const response = await invokeInference(
    jsonBody
      .replace('"completion_tokens":2', '"completion_tokens":0')
      .replace('"content":"answer"', '"content":""'),
    {
      fields: { n: 1 },
    },
  );
  expect(response.status, response.wire).toBe(200);
  expect(response.finalized).toEqual(["UNKNOWN"]);
  expect(response.deliveryReviews[0]).toMatchObject({
    reason: "NO_OUTPUT",
    measured: { usage: { input_tokens: "3", output_tokens: "0" } },
  });
});

test("symptom: Anthropic SSE ignores provisional output_tokens in strict mode and estimates plaintext output while keeping input_tokens by default", async () => {
  const anthropicPayload = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        model: "test-chat",
        role: "assistant",
        content: [],
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "An actual answer" },
    },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");

  const strict = await invokeInference(anthropicPayload, {
    operation: "messages",
    stream: true,
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(strict.status, strict.wire).toBe(200);
  expect(strict.wire).toContain("An actual answer");
  expect(strict.wire).toContain("invalid_upstream_usage");
  expect(strict.wire).not.toContain("event: message_stop");
  expect(strict.finalized).toEqual(["UNKNOWN"]);

  const estimated = await invokeInference(anthropicPayload, {
    operation: "messages",
    stream: true,
  });
  expect(estimated.status, estimated.wire).toBe(200);
  expect(estimated.wire).toContain("event: message_stop");
  expect(estimated.finalized).toEqual(["SETTLED"]);
  expect(estimated.settledUsages).toEqual([{ input_tokens: "10", output_tokens: "4" }]);
});

test("symptom: Gemini SSE strips stale output usage in strict mode and estimates full plaintext output by default", async () => {
  const geminiPayload = [
    {
      candidates: [{ index: 0, content: { role: "model", parts: [{ text: "Beginning" }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 },
    },
    {
      candidates: [
        {
          index: 0,
          content: { role: "model", parts: [{ text: "Rest of the answer" }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 10 },
    },
  ]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");

  const strict = await invokeInference(geminiPayload, {
    operation: "gemini",
    stream: true,
    fields: { contents: [{ parts: [{ text: "Hi" }] }] },
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(strict.status, strict.wire).toBe(200);
  expect(strict.wire).toContain("Beginning");
  expect(strict.wire).toContain("invalid_upstream_usage");
  expect(strict.wire).not.toContain('"finishReason":"STOP"');
  expect(strict.finalized).toEqual(["UNKNOWN"]);

  const estimated = await invokeInference(geminiPayload, {
    operation: "gemini",
    stream: true,
    fields: { contents: [{ parts: [{ text: "Hi" }] }] },
  });
  expect(estimated.status, estimated.wire).toBe(200);
  expect(estimated.wire).toContain('"finishReason":"STOP"');
  expect(estimated.finalized).toEqual(["SETTLED"]);
  expect(estimated.settledUsages).toEqual([{ input_tokens: "10", output_tokens: "7" }]);
});

test("stream plaintext estimation clamps estimated tokens to held funds so estimation never fabricates debt", async () => {
  const longChinese = "你好世界测试估算截断".repeat(20);
  const sseBody =
    `data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"${longChinese}"}}]}\n\n` +
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
    "data: [DONE]\n\n";
  const response = await invokeInference(sseBody, {
    stream: true,
    fast: true,
    heldAtoms: "50",
  });
  expect(response.status, response.wire).toBe(200);
  expect(response.finalized).toEqual(["SETTLED"]);
  const usage = response.settledUsages[0]!;
  const total = Number(usage.input_tokens) + Number(usage.output_tokens);
  expect(total).toBeGreaterThanOrEqual(45);
  expect(total).toBeLessThanOrEqual(50);
  expect(Number(usage.output_tokens)).toBeGreaterThan(0);
  expect(response.estimatedStreamSettlements).toBe(1);
});

test("Responses accepts an explicitly local shell", async () => {
  const response = await invokeInference(
    '{"id":"resp_test","object":"response","model":"test-chat","status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":0}}',
    {
      operation: "responses",
      fields: { input: "Hi", tools: [{ type: "shell", environment: { type: "local" } }] },
    },
  );
  expect(response.status, response.wire).toBe(200);
  expect(response.finalized).toEqual(["UNKNOWN"]);
  expect(response.deliveryReviews[0]).toMatchObject({
    reason: "NO_OUTPUT",
    measured: { usage: { input_tokens: "3", output_tokens: "0" } },
  });
});

test.each([false, true])(
  "property: Responses rejects background work before reservation or dispatch (stream=%s)",
  async (stream) => {
    const completed = {
      id: "resp_complete",
      object: "response",
      model: "test-chat",
      status: "completed",
      output: [
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "answer" }] },
      ],
      usage: { input_tokens: 3, output_tokens: 2 },
    };
    const queued = {
      id: "resp_pending",
      object: "response",
      model: "test-chat",
      status: "queued",
      output: [],
      usage: null,
    };
    const run = (background: boolean | string | undefined) => {
      const output = background === undefined || background === false ? completed : queued;
      return invokeInference(
        stream
          ? sourceFrames([
              {
                type: output === completed ? "response.completed" : "response.queued",
                response: output,
              },
            ])
          : JSON.stringify(output),
        {
          operation: "responses",
          stream,
          fields: { input: "Summarize this", background },
        },
      );
    };
    for (const background of [undefined, false]) {
      const result = await run(background);
      expect(result.status, result.wire).toBe(200);
      expect(result.dispatches).toBe(1);
      expect(result.settledUsages).toEqual([{ input_tokens: "3", output_tokens: "2" }]);
    }
    for (const [background, status, code] of [
      [true, 422, "unsupported_capability"],
      ["true", 400, "invalid_request"],
    ] as const) {
      const result = await run(background);
      expect(result.status, result.wire).toBe(status);
      expect(JSON.parse(result.wire)).toMatchObject({ error: { code } });
      expect(result.holds).toBe(0);
      expect(result.dispatches).toBe(0);
    }
  },
);

test.each([
  {
    name: "chat clean EOF without finish_reason or DONE",
    operation: "chat" as const,
    fields: {},
    body: 'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n',
    forbidden: "data: [DONE]",
  },
  {
    name: "chat DONE without prior finish_reason",
    operation: "chat" as const,
    fields: {},
    body:
      'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n' +
      "data: [DONE]\n\n",
    forbidden: "data: [DONE]",
  },
  {
    name: "chat DONE only",
    operation: "chat" as const,
    fields: {},
    body: "data: [DONE]\n\n",
    forbidden: "data: [DONE]",
  },
  {
    name: "responses clean EOF without response.completed",
    operation: "responses" as const,
    fields: { input: "Hi" },
    body: 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","output_index":0,"delta":"partial"}\n\n',
    forbidden: "response.completed",
  },
])(
  "truncated stream ($name) emits stream_truncated without synthetic completion and stays UNKNOWN in strict mode",
  async ({ operation, fields, body, forbidden }) => {
    for (const fast of [false, true]) {
      const response = await invokeInference(body, {
        operation,
        fields,
        stream: true,
        fast,
        configOverrides: { streamEstimatedSettlement: false },
      });
      expect(response.status, response.wire).toBe(200);
      expect(response.dispatches).toBe(1);
      expect(response.finalized).toEqual(["UNKNOWN"]);
      expect(response.wire).toContain("stream_truncated");
      expect(response.wire).not.toContain(forbidden);
    }
  },
);

test("Responses top-level error and response.failed streams fail cleanly before or after text without poisoning healthy requests", async () => {
  const errorStreams = [
    'event: error\ndata: {"type":"error","error":null,"code":429,"message":"quota exceeded"}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","output_index":0,"delta":"valid prefix"}\n\n' +
      'event: error\ndata: {"type":"error","error":null,"code":500,"message":"upstream failed"}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","output_index":0,"delta":"before failed"}\n\n' +
      'event: response.failed\ndata: {"type":"response.failed","response":{"id":"r1","status":"failed","error":{"message":"failed"}}}\n\n',
  ];
  for (const fast of [false, true]) {
    for (const sse of errorStreams) {
      const failed = await invokeInference(sse, {
        operation: "responses",
        fields: { input: "Hi" },
        stream: true,
        fast,
        configOverrides: { streamEstimatedSettlement: false },
      });
      expect(failed.status, failed.wire).toBe(200);
      expect(failed.finalized).toEqual(["UNKNOWN"]);
      expect(failed.wire).toContain("upstream_error");
      expect(failed.wire).not.toContain("response.completed");
    }
    const healthy = await invokeInference(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","output_index":0,"delta":"ok"}\n\n' +
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r_ok","object":"response","model":"test-chat","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":3,"output_tokens":2}}}\n\n',
      {
        operation: "responses",
        fields: { input: "Hi" },
        stream: true,
        fast,
      },
    );
    expect(healthy.status, healthy.wire).toBe(200);
    expect(healthy.finalized).toEqual(["SETTLED"]);
    expect(healthy.wire).toContain("response.completed");
  }
});

const unreviewedOutput = {
  customerBasis: "REQUEST_COMPLETION",
  supplierBasis: "REQUEST_COMPLETION",
  outputPolicy: "on_response",
  transformStreamContent: () => null,
} as const;

test.each(["text/plain", "text/html; charset=utf-8", "application/octet-stream"])(
  "symptom: a request-priced chat response sent as %s skips output review and reaches the client",
  async (responseContentType) => {
    const response = await invokeInference("unreviewed answer", {
      ...unreviewedOutput,
      responseContentType,
    });
    expect(response.status, response.wire).toBe(502);
    expect(JSON.parse(response.wire)).toMatchObject({ error: { code: "invalid_upstream" } });
    expect(response.wire).not.toContain("unreviewed answer");
    expect(response.finalized).toEqual(["UNKNOWN"]);
  },
);

test("a request-priced JSON chat response is blocked by the same output review", async () => {
  const response = await invokeInference(jsonBody, unreviewedOutput);
  expect(response.status, response.wire).toBe(400);
  expect(response.wire).not.toContain("answer");
  expect(response.finalized).toEqual(["SETTLED"]);
});

const brokenBodies = [
  {
    name: "a lost connection",
    streamBodyEnd: Object.assign(new Error("read ECONNRESET 10.0.0.8:443"), { code: "ECONNRESET" }),
    status: 502,
    code: "upstream_error",
  },
  {
    name: "an attempt timeout",
    streamBodyEnd: "stall" as const,
    status: 504,
    code: "upstream_timeout",
  },
  {
    name: "malformed chunk framing",
    streamBodyEnd: new GatewayError(502, "invalid_upstream", "Invalid chunk line"),
    status: 502,
    code: "invalid_upstream",
  },
];

test.each(brokenBodies)(
  "symptom: $name during the response body reports an internal error and keeps the channel healthy",
  async ({ streamBodyEnd, status, code }) => {
    const response = await invokeInference(jsonBody, {
      streamBody: true,
      streamBodyEnd,
      circuitFailures: 1,
      configOverrides: { attemptTimeoutMs: 100 },
    });
    expect(response.status, response.wire).toBe(status);
    expect(JSON.parse(response.wire)).toMatchObject({ error: { code } });
    expect(response.wire).not.toContain("10.0.0.8");
    expect(response.finalized).toEqual(["UNKNOWN"]);
    expect(response.channelAvailable).toBe(false);
  },
);

test.each([
  {
    operation: "chat" as const,
    frame: { id: "c", choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }] },
  },
  {
    operation: "completions" as const,
    frame: { id: "c", choices: [{ index: 0, text: "partial", finish_reason: null }] },
  },
])(
  "symptom: a lost connection during a $operation stream exposes the internal upstream address",
  async ({ operation, frame }) => {
    const response = await invokeInference("", {
      stream: true,
      operation,
      ...(operation === "completions" ? { fields: { prompt: "hi" } } : {}),
      streamChunks: [new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`)],
      streamBodyEnd: new Error("read ECONNRESET 10.0.0.8:443"),
    });
    expect(response.wire).toContain("partial");
    expect(response.wire).toContain("stream_interrupted");
    expect(response.wire).not.toContain("10.0.0.8");
  },
);

test("a complete response body keeps the channel available after one request", async () => {
  const response = await invokeInference(jsonBody, { streamBody: true, circuitFailures: 1 });
  expect(response.status, response.wire).toBe(200);
  expect(response.finalized).toEqual(["SETTLED"]);
  expect(response.channelAvailable).toBe(true);
});

test.each([300, 301, 302, 303, 304, 307, 308])(
  "symptom: an upstream HTTP %i reaches the client as a redirect instead of a gateway error",
  async (upstreamStatus) => {
    const response = await invokeInference("{}", { upstreamStatus });
    expect(response.status, response.wire).toBe(502);
    expect(JSON.parse(response.wire)).toMatchObject({ error: { code: "upstream_error" } });
    expect(response.finalized).toEqual(["RELEASED"]);
  },
);

test.each([
  {
    name: "a lost connection",
    headerFailure: new Error("read ECONNRESET 10.0.0.8:443"),
    code: "upstream_error",
  },
  {
    name: "a malformed status line",
    headerFailure: new GatewayError(502, "invalid_upstream", "Malformed upstream HTTP status line"),
    code: "invalid_upstream",
  },
])(
  "symptom: $name before response headers is reported as a timeout with the raw transport message",
  async ({ headerFailure, code }) => {
    const response = await invokeInference(jsonBody, { headerFailure });
    expect(response.status, response.wire).toBe(502);
    expect(JSON.parse(response.wire)).toMatchObject({ error: { code } });
    expect(response.wire).not.toContain("10.0.0.8");
    expect(response.finalized).toEqual(["UNKNOWN"]);
  },
);

test.each([
  { name: "a buffered", streamBody: false },
  { name: "a chunked", streamBody: true },
])(
  "symptom: $name upstream response above the size limit tells the client its request is too large",
  async ({ streamBody }) => {
    const body = JSON.parse(jsonBody) as { choices: [{ message: { content: string } }] };
    body.choices[0].message.content = "a".repeat(4096);
    const response = await invokeInference(JSON.stringify(body), {
      streamBody,
      circuitFailures: 1,
      configOverrides: { maxBodyBytes: 1024 },
    });
    expect(response.status, response.wire).toBe(502);
    expect(JSON.parse(response.wire)).toMatchObject({ error: { code: "invalid_upstream" } });
    expect(response.finalized).toEqual(["UNKNOWN"]);
    expect(response.channelAvailable).toBe(true);
  },
);
