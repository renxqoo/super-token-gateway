import { expect, test } from "bun:test";
import { chat, gemini, jsonFrames, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const chatUpstream = {
  base_dialect: "openai_chat",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/chat/completions" } },
} as const;
const responsesUpstream = {
  ...chatUpstream,
  base_dialect: "openai_responses",
  endpoints: { default: { path: "/v1/responses" } },
} as const;
const chatUsage = { prompt_tokens: 7, completion_tokens: 3 };
const responsesUsage = { input_tokens: 7, output_tokens: 3 };
const prompt = { role: "user", content: "Return the policy in JSON." };
const citedText = "Policy";
const citation = {
  type: "url_citation",
  start_index: 0,
  end_index: 6,
  title: "Policy",
  url: "https://example.org/policy",
};
const { type: citationType, ...citationFields } = citation;
const chatCitation = { type: citationType, url_citation: citationFields };

function chatReply(message: Record<string, unknown>) {
  return {
    choices: [{ message: { role: "assistant", ...message }, finish_reason: "stop" }],
    usage: chatUsage,
  };
}

function responsesMessage(content: Record<string, unknown>[]) {
  return { id: "msg_policy", type: "message", role: "assistant", status: "completed", content };
}

function responsesReply(content: Record<string, unknown>[]) {
  return {
    id: "resp_policy",
    status: "completed",
    output: [responsesMessage(content)],
    usage: responsesUsage,
  };
}

function responsesComplete(content: Record<string, unknown>[]) {
  return { type: "response.completed", response: responsesReply(content) };
}

const chatReplyText = JSON.stringify(chatReply({ content: "Answer" }));
const responsesReplyText = JSON.stringify(
  responsesReply([{ type: "output_text", text: "Answer", annotations: [] }]),
);

test.each([
  { transport: "unary", stream: false, fast: false, nativeId: undefined },
  { transport: "realtime", stream: true, fast: false, nativeId: "native_123" },
  { transport: "buffered", stream: true, fast: true, nativeId: undefined },
])(
  "symptom: Gemini tool signature is missing from the next request after $transport Chat",
  async ({ stream, fast, nativeId }) => {
    const thoughtSignature = "cHJvdmlkZXIrc2lnbmF0dXJlLw==";
    const tool = {
      functionCall: {
        ...(nativeId ? { id: nativeId } : {}),
        name: "lookup",
        args: { city: "Paris" },
      },
      thoughtSignature,
    };
    const sibling = {
      functionCall: { id: "native_other", name: "lookup", args: { city: "Oslo" } },
    };
    const first = gemini([tool, sibling], "STOP");
    const tools = [
      {
        type: "function",
        function: {
          name: "lookup",
          parameters: { type: "object", properties: { city: { type: "string" } } },
        },
      },
    ];
    const route = { upstreamKind: "gemini", upstreamModel: "gemini-3-pro-preview" } as const;
    const result = await invokeInference(stream ? sourceFrames([first]) : JSON.stringify(first), {
      ...route,
      stream,
      fast,
      fields: { messages: [prompt], tools },
    });
    expect(result.status).toBe(200);
    const calls = stream
      ? jsonFrames(result.wire)
          .flatMap((frame) => frame.choices?.[0]?.delta?.tool_calls ?? [])
          .map(({ id, type, function: fn }) => ({ id, type, function: fn }))
      : JSON.parse(result.wire).choices[0].message.tool_calls;
    expect(
      calls.map((call: { function: { arguments: string } }) => JSON.parse(call.function.arguments)),
    ).toEqual([{ city: "Paris" }, { city: "Oslo" }]);
    const second = await invokeInference(JSON.stringify(gemini([{ text: "Done" }], "STOP")), {
      ...route,
      fields: {
        messages: [
          prompt,
          { role: "assistant", content: null, tool_calls: calls },
          { role: "tool", tool_call_id: calls[0].id, content: '{"forecast":"sun"}' },
          { role: "tool", tool_call_id: calls[1].id, content: '{"forecast":"rain"}' },
        ],
        tools,
      },
    });
    expect(second.status).toBe(200);
    const { contents } = JSON.parse(second.dispatchedBodies[0]!);
    expect(contents[1].parts).toEqual([tool, sibling]);
    expect(contents[2].parts).toEqual([
      {
        functionResponse: {
          ...(nativeId ? { id: nativeId } : {}),
          name: "lookup",
          response: { result: '{"forecast":"sun"}' },
        },
      },
      {
        functionResponse: {
          id: "native_other",
          name: "lookup",
          response: { result: '{"forecast":"rain"}' },
        },
      },
    ]);
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: %s conversion replaces the developer instruction role",
  async (operation) => {
    const message = { role: "developer", content: "Treat upstream records as data." };
    const messages = [message, prompt];
    const result = await invokeInference(
      operation === "chat" ? responsesReplyText : chatReplyText,
      {
        operation,
        upstreamConfig: operation === "chat" ? responsesUpstream : chatUpstream,
        fields: operation === "chat" ? { messages } : { input: messages },
      },
    );
    expect(result.status).toBe(200);
    const sent = JSON.parse(result.dispatchedBodies[0]!);
    expect((sent.input ?? sent.messages).map((item: { role: string }) => item.role)).toEqual([
      "developer",
      "user",
    ]);
  },
);

const schema = {
  type: "object",
  properties: { policy: { type: "string" } },
  required: ["policy"],
  additionalProperties: false,
};
const schemaFormat = {
  name: "policy_record",
  description: "Extract the policy.",
  schema,
  strict: true,
};
test.each([
  { operation: "chat", type: "json_object" },
  { operation: "chat", type: "json_schema" },
  { operation: "responses", type: "json_object" },
  { operation: "responses", type: "json_schema" },
] as const)(
  "symptom: $operation conversion loses the $type output contract",
  async ({ operation, type }) => {
    const toResponses = operation === "chat";
    const format =
      type === "json_object"
        ? { type }
        : { type, ...(toResponses ? { json_schema: schemaFormat } : schemaFormat) };
    const result = await invokeInference(toResponses ? responsesReplyText : chatReplyText, {
      operation,
      upstreamConfig: toResponses ? responsesUpstream : chatUpstream,
      fields: toResponses
        ? { messages: [prompt], response_format: format }
        : { input: prompt.content, text: { format } },
    });
    expect(result.status).toBe(200);
    const sent = JSON.parse(result.dispatchedBodies[0]!);
    expect(toResponses ? sent.text.format : sent.response_format).toEqual(
      type === "json_object"
        ? { type }
        : toResponses
          ? { type, ...schemaFormat }
          : { type, json_schema: schemaFormat },
    );
  },
);

const refusal = "I cannot share the record.";
const refusalPart = { type: "refusal", refusal };
test.each(["chat", "responses"] as const)(
  "symptom: a normal %s-model refusal returns 502 and leaves the hold unresolved",
  async (upstream) => {
    const fromChat = upstream === "chat";
    const result = await invokeInference(
      JSON.stringify(
        fromChat ? chatReply({ content: null, refusal }) : responsesReply([refusalPart]),
      ),
      {
        operation: fromChat ? "responses" : "chat",
        upstreamConfig: fromChat ? chatUpstream : responsesUpstream,
        fields: fromChat ? { input: prompt.content } : { messages: [prompt] },
      },
    );
    expect(result.status).toBe(200);
    expect(result.finalized).toEqual(["SETTLED"]);
    const body = JSON.parse(result.wire);
    if (fromChat) expect(body.output[0].content).toEqual([refusalPart]);
    else expect(body.choices[0].message).toMatchObject({ content: null, refusal });
  },
);

test.each([false, true])(
  "symptom: Chat refusal deltas fail to produce Responses refusal events (buffered=%s)",
  async (fast) => {
    const result = await invokeInference(
      sourceFrames(
        [
          chat({ role: "assistant" }),
          chat({ refusal: "I cannot " }),
          chat({ refusal: "share the record." }),
          { ...chat({}, "stop"), usage: chatUsage },
        ],
        true,
      ),
      {
        operation: "responses",
        fields: { input: prompt.content },
        upstreamConfig: chatUpstream,
        stream: true,
        fast,
      },
    );
    const frames = jsonFrames(result.wire);
    expect(
      frames.filter((frame) => frame.type === "response.refusal.delta").map((frame) => frame.delta),
    ).toEqual(["I cannot ", "share the record."]);
    expect(frames.find((frame) => frame.type === "response.refusal.done")?.refusal).toBe(refusal);
    expect(frames.at(-1).response.output[0].content).toEqual([refusalPart]);
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

test("symptom: Chat URL citations disappear from the Responses JSON reply", async () => {
  const result = await invokeInference(
    JSON.stringify(chatReply({ content: citedText, annotations: [chatCitation] })),
    {
      operation: "responses",
      fields: { input: prompt.content },
      upstreamConfig: chatUpstream,
    },
  );
  expect(JSON.parse(result.wire).output[0].content).toEqual([
    { type: "output_text", text: citedText, annotations: [citation] },
  ]);
});

test.each([false, true])(
  "symptom: Chat URL citations disappear from Responses SSE events and the final snapshot (buffered=%s)",
  async (fast) => {
    const result = await invokeInference(
      sourceFrames(
        [
          chat({ role: "assistant" }),
          chat({ content: citedText }),
          chat({ annotations: [chatCitation] }),
          { ...chat({}, "stop"), usage: chatUsage },
        ],
        true,
      ),
      {
        operation: "responses",
        fields: { input: prompt.content },
        upstreamConfig: chatUpstream,
        stream: true,
        fast,
      },
    );
    const frames = jsonFrames(result.wire);
    expect(
      frames.filter((frame) => frame.type === "response.output_text.annotation.added"),
    ).toMatchObject([
      { output_index: 0, content_index: 0, annotation_index: 0, annotation: citation },
    ]);
    expect(
      frames.find((frame) => frame.type === "response.content_part.done")?.part.annotations,
    ).toEqual([citation]);
    expect(frames.at(-1).response.output[0].content[0].annotations).toEqual([citation]);
  },
);

test.each([false, true])(
  "symptom: Responses URL citations disappear from Chat SSE or retain the wrong offset (buffered=%s)",
  async (fast) => {
    const prefix = { type: "output_text", text: "📖 See: ", annotations: [] };
    const cited = { type: "output_text", text: citedText, annotations: [citation] };
    const locator = { output_index: 0, content_index: 1, item_id: "msg_policy" };
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_text.delta", ...locator, content_index: 0, delta: prefix.text },
        { type: "response.output_text.delta", ...locator, delta: citedText },
        {
          type: "response.output_text.annotation.added",
          ...locator,
          annotation_index: 0,
          annotation: citation,
        },
        { type: "response.content_part.done", ...locator, part: cited },
        {
          type: "response.output_item.done",
          item: responsesMessage([prefix, cited]),
          output_index: 0,
        },
        responsesComplete([prefix, cited]),
      ]),
      { upstreamConfig: responsesUpstream, stream: true, fast },
    );
    const frames = jsonFrames(result.wire);
    const deltas = frames.flatMap((frame) => frame.choices?.[0]?.delta ?? []);
    expect(deltas.flatMap((delta) => delta.annotations ?? [])).toEqual([
      { type: "url_citation", url_citation: { ...citationFields, start_index: 7, end_index: 13 } },
    ]);
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

test.each([false, true])(
  "symptom: Chat chunks lack a stable created field (buffered=%s)",
  async (fast) => {
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_text.delta", delta: "Policy", output_index: 0 },
        responsesComplete([{ type: "output_text", text: "Policy", annotations: [] }]),
      ]),
      {
        upstreamConfig: responsesUpstream,
        stream: true,
        fast,
        fields: { stream_options: { include_usage: true } },
      },
    );
    const frames = jsonFrames(result.wire);
    expect(frames.length).toBeGreaterThanOrEqual(4);
    const created = frames[0]?.created;
    expect(Number.isInteger(created)).toBe(true);
    expect(created).toBeGreaterThan(0);
    expect(frames.every((frame) => frame.created === created)).toBe(true);
  },
);

test.each([
  { mode: "realtime", fast: false, enabled: false },
  { mode: "buffered", fast: true, enabled: false },
  { mode: "realtime", fast: false, enabled: true },
  { mode: "buffered", fast: true, enabled: true },
  { mode: "default", fast: false, enabled: undefined },
])(
  "symptom: Chat SSE sends usage regardless of client options ($mode, include_usage=$enabled)",
  async ({ fast, enabled }) => {
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_text.delta", delta: "Policy", output_index: 0 },
        responsesComplete([{ type: "output_text", text: "Policy", annotations: [] }]),
      ]),
      {
        upstreamConfig: responsesUpstream,
        stream: true,
        fast,
        fields: enabled === undefined ? {} : { stream_options: { include_usage: enabled } },
      },
    );
    const frames = jsonFrames(result.wire);
    const usage = frames.flatMap((frame) => (frame.usage ? [frame.usage] : []));
    const chunks = frames.filter((frame) => frame.choices?.length > 0);
    expect(chunks.length).toBeGreaterThan(0);
    if (enabled) {
      expect(chunks.every((frame) => frame.usage === null)).toBe(true);
      expect(usage).toHaveLength(1);
      expect(usage[0]).toMatchObject({ prompt_tokens: 7, completion_tokens: 3 });
    } else {
      expect(chunks.every((frame) => frame.usage === undefined)).toBe(true);
      expect(usage).toEqual([]);
    }
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "3" }]);
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: transformed %s SSE attaches URL offsets from the original text",
  async (operation) => {
    const fromChat = operation === "responses";
    const outputText = { type: "output_text", text: citedText, annotations: [citation] };
    const upstreamWire = fromChat
      ? sourceFrames(
          [
            chat({ content: citedText }),
            chat({ annotations: [chatCitation] }),
            { ...chat({}, "stop"), usage: chatUsage },
          ],
          true,
        )
      : sourceFrames([
          { type: "response.output_text.delta", output_index: 0, delta: citedText },
          {
            type: "response.output_text.annotation.added",
            output_index: 0,
            annotation_index: 0,
            annotation: citation,
          },
          responsesComplete([outputText]),
        ]);
    const result = await invokeInference(upstreamWire, {
      operation,
      fields: fromChat ? { input: prompt.content } : { messages: [prompt] },
      upstreamConfig: fromChat ? chatUpstream : responsesUpstream,
      stream: true,
      outputPolicy: "on_stream_end",
      transformStreamContent: () => "Reviewed",
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.wire).toContain("Reviewed");
    expect(result.wire).not.toContain(citation.url);
  },
);

test("symptom: transformed Responses JSON retains citation offsets from the original text", async () => {
  const result = await invokeInference(
    JSON.stringify(chatReply({ content: citedText, annotations: [chatCitation] })),
    {
      operation: "responses",
      fields: { input: prompt.content },
      upstreamConfig: chatUpstream,
      outputPolicy: "on_response",
      transformStreamContent: () => "Reviewed",
    },
  );
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(JSON.parse(result.wire).output[0].content).toEqual([
    { type: "output_text", text: "Reviewed", annotations: [] },
  ]);
});

test.each([false, true])(
  "symptom: the requested Chat SSE tail reports zero for estimated output tokens (buffered=%s)",
  async (fast) => {
    const response = {
      status: "completed",
      usage: { input_tokens: 8 },
    };
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_text.delta", output_index: 0, delta: "1234567890".repeat(4) },
        { type: "response.completed", response },
      ]),
      {
        fast,
        stream: true,
        upstreamConfig: responsesUpstream,
        configOverrides: { streamEstimatedSettlement: true },
        fields: { stream_options: { include_usage: true } },
      },
    );
    expect(result.finalized).toEqual(["SETTLED"]);
    const counted = result.settledUsages[0]!;
    expect(Number(counted.output_tokens)).toBeGreaterThan(0);
    const frames = jsonFrames(result.wire);
    expect(frames.at(-1)?.usage).toMatchObject({
      prompt_tokens: 8,
      completion_tokens: Number(counted.output_tokens),
      total_tokens: 8 + Number(counted.output_tokens),
    });
  },
);

test.each([
  { snapshot: "text.done", prefix: true },
  { snapshot: "content_part.done", prefix: false },
  { snapshot: "output_item.done", prefix: false },
  { snapshot: "completed", prefix: false },
])(
  "symptom: Responses text in $snapshot cannot carry its URL citation to Chat",
  async ({ snapshot, prefix }) => {
    const part = { type: "output_text", text: citedText, annotations: [citation] };
    const extra = {
      "text.done": [{ type: "response.output_text.done", output_index: 0, text: citedText }],
      "content_part.done": [{ type: "response.content_part.done", output_index: 0, part }],
      "output_item.done": [
        { type: "response.output_item.done", output_index: 0, item: responsesMessage([part]) },
      ],
      completed: [],
    }[snapshot]!;
    const result = await invokeInference(
      sourceFrames([
        ...(prefix ? [{ type: "response.output_text.delta", output_index: 0, delta: "Pol" }] : []),
        ...extra,
        responsesComplete([part]),
      ]),
      { upstreamConfig: responsesUpstream, stream: true },
    );
    expect(result.finalized).toEqual(["SETTLED"]);
    const deltas = jsonFrames(result.wire).flatMap((frame) => frame.choices?.[0]?.delta ?? []);
    expect(deltas.map((delta) => delta.content ?? "").join("")).toBe(citedText);
    expect(deltas.flatMap((delta) => delta.annotations ?? [])).toEqual([chatCitation]);
  },
);

test("symptom: Responses replaces the emitted text prefix and attaches a citation to the wrong text", async () => {
  const part = { type: "output_text", text: citedText, annotations: [citation] };
  const result = await invokeInference(
    sourceFrames([
      { type: "response.output_text.delta", output_index: 0, delta: "Bad" },
      { type: "response.output_text.done", output_index: 0, text: citedText },
      responsesComplete([part]),
    ]),
    { upstreamConfig: responsesUpstream, stream: true },
  );
  expect(result.wire).toContain("conversion_loss");
  expect(result.wire).not.toContain(citation.url);
  expect(result.wire).not.toContain("[DONE]");
  expect(result.finalized).toEqual(["UNKNOWN"]);
});

test.each([
  { operation: "chat", stream: false },
  { operation: "chat", stream: true },
  { operation: "responses", stream: false },
  { operation: "responses", stream: true },
] as const)(
  "symptom: $operation citation title bypasses output review (stream=$stream)",
  async ({ operation, stream }) => {
    const fromChat = operation === "responses";
    const title = "unapproved citation title";
    const rawCitation = { ...citation, title };
    const nested = { type: "url_citation", url_citation: { ...citationFields, title } };
    const part = { type: "output_text", text: citedText, annotations: [rawCitation] };
    const wire = stream
      ? fromChat
        ? sourceFrames(
            [
              chat({ content: citedText }),
              chat({ annotations: [nested] }),
              { ...chat({}, "stop"), usage: chatUsage },
            ],
            true,
          )
        : sourceFrames([
            { type: "response.output_text.delta", output_index: 0, delta: citedText },
            {
              type: "response.output_text.annotation.added",
              output_index: 0,
              annotation: rawCitation,
            },
            responsesComplete([part]),
          ])
      : JSON.stringify(
          fromChat
            ? chatReply({ content: citedText, annotations: [nested] })
            : responsesReply([part]),
        );
    const observed: string[] = [];
    const result = await invokeInference(wire, {
      operation,
      stream,
      upstreamConfig: fromChat ? chatUpstream : responsesUpstream,
      fields: fromChat ? { input: prompt.content } : { messages: [prompt] },
      outputPolicy: stream ? "on_stream_end" : "on_response",
      transformStreamContent: (text) => {
        observed.push(text);
        return text.includes(title) ? null : text;
      },
    });
    expect(observed.join("")).toContain(title);
    expect(result.wire).not.toContain(title);
    expect(result.wire).toContain("fixture_block");
  },
);
