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

test.each(["responses", "chat"] as const)(
  "symptom: %s stream billing loses text supplied by Responses completion snapshots",
  async (operation) => {
    const value = "abcdefghij".repeat(8);
    for (const fast of [false, true]) {
      for (const prefixLength of [0, 1, 4, 79, 80]) {
        for (const reported of [undefined, 0] as const) {
          const part = { type: "output_text", text: value, annotations: [] };
          const item = { type: "message", role: "assistant", content: [part] };
          const frames = [
            ...(prefixLength
              ? [{ type: "response.output_text.delta", delta: value.slice(0, prefixLength) }]
              : []),
            ...(prefixLength
              ? [
                  { type: "response.output_text.done", text: value },
                  { type: "response.output_item.done", item },
                ]
              : []),
            {
              type: "response.completed",
              response: {
                status: "completed",
                output: [item],
                usage: {
                  input_tokens: 5,
                  ...(reported === undefined ? {} : { output_tokens: reported }),
                },
              },
            },
          ];
          const result = await invokeInference(sourceFrames(frames), {
            ...options,
            operation,
            fast,
            ...(operation === "responses" ? { fields: { input: "hi" } } : {}),
            upstreamConfig: responsesUpstream,
            configOverrides: { streamEstimatedSettlement: reported === undefined },
          });
          if (reported === undefined) {
            expect(result.finalized).toEqual(["SETTLED"]);
            expect(result.estimatedStreamSettlements).toBe(1);
            expect(result.settledUsages).toEqual([{ input_tokens: "5", output_tokens: "20" }]);
            if (operation === "responses") expect(result.wire).toContain(value);
            else
              expect(
                jsonFrames(result.wire)
                  .map((frame) => frame.choices?.[0]?.delta?.content ?? "")
                  .join(""),
              ).toBe(value);
          } else {
            expect(result.finalized).toEqual(["UNKNOWN"]);
            expect(result.settledUsages).toEqual([]);
            expect(result.wire).toContain("usage_alias_conflict");
          }
        }
      }
    }
  },
);

test("symptom: Responses reasoning .done suffixes are lost when multiple summary parts stream in order", async () => {
  for (const fast of [false, true]) {
    for (const count of [2, 3, 5]) {
      for (const prefixLength of [0, 4, 8]) {
        const summary = Array.from({ length: count }, (_, index) => ({
          type: "summary_text",
          text: `Reason ${index}: checked. `,
        }));
        const item = { type: "reasoning", summary };
        const wire = sourceFrames([
          ...summary.flatMap((part, summary_index) => [
            ...(prefixLength
              ? [
                  {
                    type: "response.reasoning_summary_text.delta",
                    output_index: 0,
                    summary_index,
                    delta: part.text.slice(0, prefixLength),
                  },
                ]
              : []),
            {
              type: "response.reasoning_summary_text.done",
              output_index: 0,
              summary_index,
              text: part.text,
            },
            { type: "response.reasoning_summary_part.done", output_index: 0, summary_index, part },
          ]),
          { type: "response.output_item.done", item, output_index: 0 },
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [item],
              usage: { input_tokens: 3, output_tokens: 20 },
            },
          },
        ]);
        const result = await invokeInference(wire, {
          ...options,
          fast,
          upstreamConfig: responsesUpstream,
        });
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(result.wire).toContain("[DONE]");
        expect(
          jsonFrames(result.wire)
            .map((frame) => frame.choices?.[0]?.delta?.reasoning_content ?? "")
            .join(""),
        ).toBe(summary.map(({ text }) => text).join(""));
      }
    }
  }
});

test.each(["responses", "chat"] as const)(
  "symptom: %s rejects consistent Responses text when a Unicode character spans provider deltas",
  async (operation) => {
    const value = "前🙂后𝄞";
    const item = {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: value }],
    };
    for (let cut = 0; cut <= value.length; cut++) {
      const result = await invokeInference(
        sourceFrames([
          { type: "response.output_text.delta", delta: value.slice(0, cut) },
          { type: "response.output_text.delta", delta: value.slice(cut) },
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [item],
              usage: { input_tokens: 5, output_tokens: 7 },
            },
          },
        ]),
        {
          ...options,
          operation,
          ...(operation === "responses" ? { fields: { input: "hi" } } : {}),
          upstreamConfig: responsesUpstream,
        },
      );
      expect(result.finalized, `cut=${cut}`).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([{ input_tokens: "5", output_tokens: "7" }]);
      expect(
        jsonFrames(result.wire)
          .map((frame) =>
            operation === "chat"
              ? (frame.choices?.[0]?.delta?.content ?? "")
              : frame.type === "response.output_text.delta"
                ? frame.delta
                : "",
          )
          .join(""),
      ).toBe(value);
    }
  },
);

test("symptom: Chat conversion rejects Responses content_part events that carry reasoning text", async () => {
  for (const fast of [false, true]) {
    for (const prefixLength of [0, 5, 12]) {
      const content = ["First thought. ", "Second thought. "].map((text) => ({
        type: "reasoning_text",
        text,
      }));
      const item = { type: "reasoning", summary: [], content };
      const wire = sourceFrames([
        ...content.flatMap((part, content_index) => [
          { type: "response.content_part.added", content_index, part: { ...part, text: "" } },
          {
            type: "response.reasoning_text.delta",
            content_index,
            delta: part.text.slice(0, prefixLength),
          },
          { type: "response.content_part.done", content_index, part },
        ]),
        {
          type: "response.completed",
          response: {
            status: "completed",
            output: [item],
            usage: {
              input_tokens: 5,
              output_tokens: 7,
              output_tokens_details: { reasoning_tokens: 7 },
            },
          },
        },
      ]);
      const result = await invokeInference(wire, {
        ...options,
        fast,
        upstreamConfig: responsesUpstream,
      });
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        { input_tokens: "5", output_tokens: "7", reasoning_tokens: "7" },
      ]);
      expect(
        jsonFrames(result.wire)
          .map((frame) => frame.choices?.[0]?.delta?.reasoning_content ?? "")
          .join(""),
      ).toBe(content.map(({ text }) => text).join(""));
    }
  }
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

test.each([false, true])(
  "symptom: Responses tools truncated by max_output_tokens make Messages reject the entire stream (realtime=%s)",
  async (fast) => {
    const full = '{"city":"Tokyo"}';
    for (const length of [0, 1, 8, full.length - 1, full.length]) {
      for (const completionFrames of ["terminal", "item_done", "implicit_item_status"] as const) {
        for (const truncated of [false, true]) {
          const args = full.slice(0, length);
          const status = truncated ? "incomplete" : "completed";
          const item = {
            type: "function_call",
            call_id: "call_1",
            name: "lookup",
            arguments: args,
          };
          const result = await invokeInference(
            sourceFrames([
              ...(completionFrames !== "terminal"
                ? [
                    { type: "response.output_item.added", item: { ...item, arguments: "" } },
                    { type: "response.function_call_arguments.delta", delta: args.slice(0, 2) },
                    {
                      type: "response.output_item.done",
                      item:
                        completionFrames === "implicit_item_status" ? item : { ...item, status },
                    },
                  ]
                : []),
              {
                type: `response.${status}`,
                response: {
                  status,
                  ...(truncated ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
                  output: [{ ...item, status }],
                  usage: { input_tokens: 5, output_tokens: 7 },
                },
              },
            ]),
            { ...options, fast, operation: "messages", upstreamConfig: responsesUpstream },
          );
          const scenario = JSON.stringify({ args, status, completionFrames, fast });
          if (truncated || length === 0 || length === full.length) {
            const deliveredArguments = truncated ? args : args || "{}";
            const events = jsonFrames(result.wire);
            expect(
              events.map((event) => event.type),
              scenario,
            ).toEqual([
              "message_start",
              "content_block_start",
              ...(deliveredArguments ? ["content_block_delta"] : []),
              "content_block_stop",
              "message_delta",
              "message_stop",
            ]);
            expect(events[1].content_block, scenario).toEqual({
              type: "tool_use",
              id: "call_1",
              name: "lookup",
              input: {},
            });
            if (deliveredArguments)
              expect(events[2].delta, scenario).toEqual({
                type: "input_json_delta",
                partial_json: deliveredArguments,
              });
            expect(events.at(-2).delta.stop_reason, scenario).toBe(
              truncated ? "max_tokens" : "tool_use",
            );
            expect(result.finalized, scenario).toEqual(["SETTLED"]);
            expect(result.settledUsages, scenario).toEqual([
              { input_tokens: "5", output_tokens: "7" },
            ]);
          } else {
            expect(result.wire, scenario).toContain("invalid_upstream_json");
            expect(result.finalized, scenario).toEqual(["UNKNOWN"]);
          }
        }
      }
    }
  },
);

test.each(["responses", "chat", "messages", "gemini"] as const)(
  "symptom: a failed payload inside response.completed is treated as successful for %s clients",
  async (operation) => {
    for (const fast of [false, true]) {
      for (const [event, status, errorCode] of [
        ["response.completed", "completed", null],
        ["response.incomplete", "incomplete", null],
        ["response.completed", "failed", "provider_stream_error"],
        ["response.incomplete", "cancelled", "provider_stream_error"],
        ["response.completed", "completed", "provider_stream_error"],
        ["response.completed", "queued", "invalid_upstream"],
        ["response.completed", "incomplete", "invalid_upstream"],
        ["response.incomplete", "completed", "invalid_upstream"],
      ] as const) {
        const incomplete = event === "response.incomplete";
        const scenario = `${operation}/${fast}/${event}/${status}/${errorCode}`;
        const text = "Partial";
        const output = [
          { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
        ];
        const result = await invokeInference(
          sourceFrames([
            { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
            {
              type: event,
              response: {
                id: "r1",
                status,
                output,
                usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
                ...(incomplete ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
                ...(errorCode === "provider_stream_error" &&
                (status === "failed" || status === "completed")
                  ? { error: { code: "server_error", message: "upstream failure" } }
                  : {}),
              },
            },
          ]),
          {
            ...options,
            operation,
            fast,
            ...(operation === "responses" ? { fields: { input: "hi" } } : {}),
            ...(operation === "gemini" ? { fields: geminiFields } : {}),
            upstreamConfig: responsesUpstream,
          },
        );
        expect(result.wire, scenario).toContain(text);
        const frames = jsonFrames(result.wire);
        const terminal = {
          chat: `"finish_reason":"${incomplete ? "length" : "stop"}"`,
          responses: `"type":"${event}"`,
          messages: '"type":"message_stop"',
          gemini: `"finishReason":"${incomplete ? "MAX_TOKENS" : "STOP"}"`,
        }[operation];
        if (errorCode) {
          expect(result.wire, scenario).toContain(errorCode);
          expect(result.wire, scenario).not.toContain(terminal);
          expect(
            frames.some(
              (frame) =>
                frame.type === "response.completed" || frame.type === "response.incomplete",
            ),
            scenario,
          ).toBe(false);
          expect(result.wire, scenario).not.toContain("[DONE]");
          expect(result.finalized, scenario).toEqual(["UNKNOWN"]);
          expect(result.settledUsages, scenario).toEqual([]);
        } else {
          expect(result.wire.match(new RegExp(terminal, "g"))?.length, scenario).toBe(1);
          expect(result.finalized, scenario).toEqual(["SETTLED"]);
          expect(result.settledUsages, scenario).toEqual([
            { input_tokens: "3", output_tokens: "1" },
          ]);
        }
      }
    }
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
