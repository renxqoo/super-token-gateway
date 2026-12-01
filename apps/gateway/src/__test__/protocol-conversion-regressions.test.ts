import { expect, test } from "bun:test";
import {
  geminiFields,
  jsonFrames,
  options,
  sourceFrames,
} from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const responsesUpstream = {
  base_dialect: "openai_responses",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/responses" } },
} as const;

const chatResponse = JSON.stringify({
  choices: [{ message: { content: "Agreed" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 5, completion_tokens: 1 },
});

test.each([false, true])(
  "symptom: native Responses estimated billing counts a tool argument snapshot twice (buffered=%s)",
  async (fast) => {
    const args = '{"city":"Tokyo"}';
    const item = { type: "function_call", name: "lookup", call_id: "call_1", arguments: "" };
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_item.added", output_index: 0, item },
        { type: "response.function_call_arguments.delta", output_index: 0, delta: args },
        { type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args } },
        {
          type: "response.completed",
          response: { status: "completed", usage: { input_tokens: 5 } },
        },
      ]),
      {
        stream: true,
        fast,
        operation: "responses",
        fields: { input: "hi" },
        upstreamConfig: responsesUpstream,
        configOverrides: { streamEstimatedSettlement: true },
      },
    );
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([{ input_tokens: "5", output_tokens: "6" }]);
    expect(result.estimatedStreamSettlements).toBe(1);
    expect(result.wire).toContain("event: response.output_item.done");
  },
);

test.each(["response.function_call_arguments.done", "response.output_item.done"] as const)(
  "symptom: the %s snapshot completes a tool but the client only receives its parameter prefix",
  async (type) => {
    const item = { type: "function_call", name: "lookup", call_id: "call_1", arguments: "" };
    const argumentsJson = '{"city":"Tokyo"}';
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_item.added", output_index: 0, item },
        { type: "response.function_call_arguments.delta", output_index: 0, delta: '{"city":' },
        type === "response.output_item.done"
          ? { type, output_index: 0, item: { ...item, arguments: argumentsJson } }
          : { type, output_index: 0, arguments: argumentsJson },
        {
          type: "response.completed",
          response: {
            status: "completed",
            usage: { input_tokens: 5, output_tokens: 6 },
          },
        },
      ]),
      { ...options, upstreamConfig: responsesUpstream },
    );
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.wire).toContain("[DONE]");
    const args = jsonFrames(result.wire).flatMap((frame) =>
      (frame.choices?.[0]?.delta?.tool_calls ?? []).map(
        (call: { function: { arguments: string } }) => call.function.arguments,
      ),
    );
    expect(args.join("")).toBe(argumentsJson);
  },
);

test("symptom: a Responses arguments snapshot assigns a Chat tool ID before the item provides its identity", async () => {
  const args = '{"city":"Tokyo"}';
  const result = await invokeInference(
    sourceFrames([
      { type: "response.function_call_arguments.done", output_index: 0, arguments: args },
      {
        type: "response.output_item.done",
        output_index: 0,
        item: { type: "function_call", call_id: "call_1", name: "lookup", arguments: args },
      },
      {
        type: "response.completed",
        response: { status: "completed", usage: { input_tokens: 5, output_tokens: 6 } },
      },
    ]),
    { ...options, upstreamConfig: responsesUpstream },
  );
  expect(result.finalized).toEqual(["SETTLED"]);
  const calls = jsonFrames(result.wire).flatMap(
    (frame) => frame.choices?.[0]?.delta?.tool_calls ?? [],
  );
  expect(calls).toMatchObject([{ id: "call_1", function: { name: "lookup", arguments: args } }]);
});

test.each(["responses", "chat"] as const)(
  "symptom: a failed payload inside response.completed is treated as successful for %s clients",
  async (operation) => {
    const frames = [
      { type: "response.output_text.delta", output_index: 0, delta: "Partial" },
      {
        type: "response.completed",
        response: {
          status: "failed",
          error: { code: "server_error", message: "upstream failure" },
          usage: { input_tokens: 3, output_tokens: 1 },
        },
      },
    ];
    const result = await invokeInference(sourceFrames(frames), {
      ...options,
      operation,
      ...(operation === "responses" ? { fields: { input: "hi" } } : {}),
      upstreamConfig: responsesUpstream,
    });
    expect(result.wire).toContain("Partial");
    expect(result.wire).toContain("provider_stream_error");
    expect(result.wire).not.toContain("response.completed");
    expect(result.wire).not.toContain("[DONE]");
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
  },
);

test.each([
  "response.refusal.done",
  "response.content_part.done",
  "response.output_item.done",
  "response.completed",
])(
  "symptom: Responses refusal carried only by %s becomes a successful empty Chat stream",
  async (event) => {
    const part = { type: "refusal", refusal: "I cannot comply" };
    const item = { type: "message", id: "msg_1", role: "assistant", content: [part] };
    const usage = { input_tokens: 3, output_tokens: 6 };
    const refusalFrame = {
      "response.refusal.done": { type: event, refusal: part.refusal },
      "response.content_part.done": { type: event, part },
      "response.output_item.done": { type: event, item },
      "response.completed": {
        type: event,
        response: { status: "completed", output: [item], usage },
      },
    }[event];
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
        refusalFrame!,
        ...(event === "response.completed"
          ? []
          : [{ type: "response.completed", response: { status: "completed", usage } }]),
      ]),
      { ...options, upstreamConfig: responsesUpstream },
    );
    expect(result.wire).toContain("[DONE]");
    const refusals = jsonFrames(result.wire).flatMap(
      (frame) => frame.choices?.[0]?.delta?.refusal ?? [],
    );
    expect(refusals.join("")).toBe(part.refusal);
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([{ input_tokens: "3", output_tokens: "6" }]);
  },
);

test.each([false, true])(
  "symptom: Gemini drops exact output usage when zero candidate count is omitted and input usage is split (buffered=%s)",
  async (fast) => {
    const result = await invokeInference(
      sourceFrames([
        { usageMetadata: { promptTokenCount: 50 } },
        {
          candidates: [{ finishReason: "MAX_TOKENS" }],
          usageMetadata: { thoughtsTokenCount: 128, totalTokenCount: 178 },
        },
      ]),
      {
        ...options,
        fast,
        operation: "gemini",
        fields: geminiFields,
        modelMaxOutputTokens: 250,
      },
    );
    expect(result.wire).not.toContain("invalid_upstream_usage");
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([
      { input_tokens: "50", output_tokens: "128", reasoning_tokens: "128" },
    ]);
    expect(result.estimatedStreamSettlements).toBe(0);
  },
);

test.each([false, true])(
  "symptom: Gemini loses final usage when zero-candidate proof precedes the thought count (buffered=%s)",
  async (fast) => {
    const result = await invokeInference(
      sourceFrames([
        { usageMetadata: { promptTokenCount: 50 } },
        {
          candidates: [{ finishReason: "MAX_TOKENS" }],
          usageMetadata: { totalTokenCount: 178 },
        },
        { usageMetadata: { thoughtsTokenCount: 128 } },
      ]),
      { ...options, fast, operation: "gemini", fields: geminiFields, modelMaxOutputTokens: 250 },
    );
    expect(result.wire).not.toContain("invalid_upstream_usage");
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([
      { input_tokens: "50", output_tokens: "128", reasoning_tokens: "128" },
    ]);
  },
);

test("symptom: Gemini rejects a terminal total before its trailer replaces provisional thought usage", async () => {
  const result = await invokeInference(
    sourceFrames([
      { usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 0, thoughtsTokenCount: 100 } },
      { candidates: [{ finishReason: "MAX_TOKENS" }], usageMetadata: { totalTokenCount: 178 } },
      { usageMetadata: { thoughtsTokenCount: 128 } },
    ]),
    { ...options, operation: "gemini", fields: geminiFields, modelMaxOutputTokens: 250 },
  );
  expect(result.wire).not.toContain("usage_alias_conflict");
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([
    { input_tokens: "50", output_tokens: "128", reasoning_tokens: "128" },
  ]);
});

test.each([
  {
    name: "retained tool input contradicts the terminal total",
    first: { promptTokenCount: 50, toolUsePromptTokenCount: 5, candidatesTokenCount: 0 },
    last: { promptTokenCount: 50, thoughtsTokenCount: 128, totalTokenCount: 178 },
  },
  {
    name: "the terminal total contradicts previously observed candidates",
    first: { promptTokenCount: 50, candidatesTokenCount: 5, thoughtsTokenCount: 100 },
    last: { thoughtsTokenCount: 128, totalTokenCount: 178 },
  },
  {
    name: "the terminal total excludes retained thought usage",
    first: { promptTokenCount: 50, candidatesTokenCount: 0, thoughtsTokenCount: 128 },
    last: { promptTokenCount: 50, totalTokenCount: 50 },
  },
])(
  "symptom: Gemini settles contradictory usage when the terminal frame omits candidate count ($name)",
  async ({ first, last }) => {
    const result = await invokeInference(
      sourceFrames([
        { usageMetadata: first },
        { candidates: [{ finishReason: "MAX_TOKENS" }], usageMetadata: last },
      ]),
      {
        ...options,
        operation: "gemini",
        fields: geminiFields,
        modelMaxOutputTokens: 250,
      },
    );
    expect(result.wire).toContain("usage_alias_conflict");
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
  },
);

test("symptom: Gemini functionResponse without response fails with 500 during Chat conversion", async () => {
  const history = (result: Record<string, unknown>) => [
    ...geminiFields.contents,
    { role: "model", parts: [{ functionCall: { id: "call_1", name: "lookup", args: {} } }] },
    { role: "user", parts: [{ functionResponse: { id: "call_1", name: "lookup", ...result } }] },
  ];
  const route = { operation: "gemini", upstreamKind: "openai" } as const;
  const valid = await invokeInference(chatResponse, {
    ...route,
    fields: { contents: history({ response: { value: 42 } }) },
  });
  expect(valid.status).toBe(200);
  expect(valid.dispatchedBodies).toHaveLength(1);
  const invalid = await invokeInference(chatResponse, {
    ...route,
    fields: { contents: history({}) },
  });
  expect(invalid.status).toBe(422);
  expect(JSON.parse(invalid.wire)).toMatchObject({ error: { gateway_code: "conversion_loss" } });
  expect(invalid.dispatchedBodies).toEqual([]);
});

test.each([undefined, { type: "message" }])(
  "symptom: missing or non-array Responses output settles as a successful empty Chat response (%j)",
  async (output) => {
    const result = await invokeInference(
      JSON.stringify({
        status: "completed",
        output,
        usage: { input_tokens: 3, output_tokens: 1 },
      }),
      { upstreamConfig: responsesUpstream },
    );
    expect(result.status).toBe(502);
    expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "invalid_upstream" } });
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
  },
);

test.each([
  { mode: "strict", emptySummary: false },
  { mode: "compat", emptySummary: false },
  { mode: "strict", emptySummary: true },
  { mode: "compat", emptySummary: true },
] as const)(
  "symptom: Responses reasoning history is silently dropped in $mode mode (empty summary=$emptySummary)",
  async ({ mode, emptySummary }) => {
    const result = await invokeInference(chatResponse, {
      operation: "responses",
      upstreamConfig: {
        ...responsesUpstream,
        base_dialect: "openai_chat",
        endpoints: { default: { path: "/v1/chat/completions" } },
      },
      requestPolicy: { conversion_mode: mode },
      fields: {
        input: [
          { role: "user", content: "Verify the total" },
          {
            type: "reasoning",
            summary: [{ type: "summary_text", text: emptySummary ? "" : "Check the subtotal" }],
            ...(emptySummary
              ? { content: [{ type: "reasoning_text", text: "Check the subtotal" }] }
              : {}),
          },
          { role: "assistant", content: "The total is 42" },
        ],
      },
    });
    if (mode === "strict") {
      expect(result.status).toBe(422);
      expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "conversion_loss" } });
      expect(result.dispatchedBodies).toEqual([]);
    } else {
      expect(result.status).toBe(200);
      expect(result.responseHeaders.get("x-gateway-dropped-fields")).toBe("reasoning_history");
      expect(JSON.parse(result.dispatchedBodies[0]!)).toMatchObject({
        messages: [
          { role: "user", content: [{ type: "text", text: "Verify the total" }] },
          { role: "assistant", content: [{ type: "text", text: "The total is 42" }] },
        ],
      });
    }
  },
);

function citedResponsesReply(annotation: Record<string, unknown>) {
  return JSON.stringify({
    status: "completed",
    output: [
      {
        type: "message",
        content: [
          { type: "output_text", text: "📖 See: ", annotations: [] },
          { type: "output_text", text: "Policy", annotations: [annotation] },
        ],
      },
    ],
    usage: { input_tokens: 3, output_tokens: 2 },
  });
}

const urlCitation = {
  type: "url_citation",
  start_index: 0,
  end_index: 6,
  title: "Policy",
  url: "https://example.org/policy",
};

test("symptom: Responses URL citations disappear when text parts are joined into a Chat reply", async () => {
  const result = await invokeInference(citedResponsesReply(urlCitation), {
    upstreamConfig: responsesUpstream,
  });
  expect(result.status).toBe(200);
  expect(JSON.parse(result.wire)).toMatchObject({
    choices: [
      {
        message: {
          content: "📖 See: Policy",
          annotations: [
            {
              type: "url_citation",
              url_citation: {
                start_index: 7,
                end_index: 13,
                title: "Policy",
                url: "https://example.org/policy",
              },
            },
          ],
        },
      },
    ],
  });
});

test("symptom: an unrepresentable Responses file citation silently disappears in a Chat reply", async () => {
  const result = await invokeInference(
    citedResponsesReply({
      type: "file_citation",
      file_id: "file_1",
      filename: "policy.txt",
      index: 0,
    }),
    { upstreamConfig: responsesUpstream },
  );
  expect(result.status).toBe(502);
  expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "conversion_loss" } });
  expect(result.finalized).toEqual(["UNKNOWN"]);
});

test("a replaced Chat response never retains citation offsets into the original text", async () => {
  const result = await invokeInference(citedResponsesReply(urlCitation), {
    upstreamConfig: responsesUpstream,
    outputPolicy: "on_response",
    transformStreamContent: () => "Removed",
  });
  expect(result.status).toBe(200);
  const parsed = JSON.parse(result.wire);
  expect(parsed.choices[0].message.content).toBe("Removed");
  expect(parsed.choices[0].message).not.toHaveProperty("annotations");
});
