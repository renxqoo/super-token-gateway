import { expect, test } from "bun:test";
import { requestCharacters } from "@gateway/protocol";
import official from "../../../../tests/fixtures/protocol-json.json";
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
const text = "Paris";
const json = '{"city":"Paris"}';
const refusal = "I cannot provide that.";
const user = { role: "user", content: "What can you provide instead?" };
const citation = official.responsesHistory.content[0]!.annotations[0]!;
const { type: citationType, ...citationDetails } = citation;

function chatResponse(message: object = { content: text, refusal: null }) {
  return {
    id: "chatcmpl_fixture",
    object: "chat.completion",
    created: 1796112000,
    choices: [
      {
        index: 0,
        message: { role: "assistant", ...message },
        finish_reason: "stop",
        logprobs: null,
      },
    ],
    usage: chatUsage,
  };
}

function responseItem(content: object[]) {
  return { ...official.responsesHistory, content };
}

function responsesResponse(output: object[]) {
  return {
    id: "resp_fixture",
    object: "response",
    created_at: 1796112000,
    status: "completed",
    output,
    usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
  };
}

function outputText(value: string, annotations: object[] = []) {
  return { type: "output_text", text: value, annotations, logprobs: [] };
}

function responsesStream(
  chunks: string[],
  citations: object[],
  options: { interleave?: boolean; reasoning?: string; followingText?: string } = {},
) {
  const output = options.reasoning ? 1 : 0;
  const at = { output_index: output, content_index: 0, item_id: official.responsesHistory.id };
  const part = outputText(chunks.join(""), citations);
  const item = responseItem([part]);
  const response = responsesResponse([item]);
  const frames: Record<string, unknown>[] = [
    {
      type: "response.created",
      response: { ...response, status: "in_progress", output: [], usage: null },
    },
    {
      type: "response.output_item.added",
      output_index: output,
      item: { ...item, status: "in_progress", content: [] },
    },
    { type: "response.content_part.added", ...at, part: outputText("") },
  ];
  if (options.reasoning) {
    const thinking = {
      id: "rs_fixture",
      type: "reasoning",
      summary: [{ type: "summary_text", text: options.reasoning }],
    };
    response.output.unshift(thinking);
    frames.splice(
      1,
      0,
      { type: "response.output_item.added", output_index: 0, item: { ...thinking, summary: [] } },
      {
        type: "response.reasoning_summary_text.delta",
        output_index: 0,
        item_id: thinking.id,
        summary_index: 0,
        delta: options.reasoning,
      },
      { type: "response.output_item.done", output_index: 0, item: thinking },
    );
  }
  const annotations = citations.map((annotation, annotation_index) => ({
    type: "response.output_text.annotation.added",
    ...at,
    annotation,
    annotation_index,
  }));
  for (const [index, delta] of chunks.entries()) {
    frames.push({ type: "response.output_text.delta", ...at, delta, logprobs: [] });
    if (index === 0 && options.interleave) frames.push(...annotations);
  }
  if (!options.interleave) frames.push(...annotations);
  frames.push(
    { type: "response.output_text.done", ...at, text: part.text, logprobs: [] },
    { type: "response.content_part.done", ...at, part },
  );
  if (options.followingText) {
    const next = { ...at, content_index: 1 };
    const following = outputText(options.followingText);
    item.content.push(following);
    frames.push(
      { type: "response.content_part.added", ...next, part: outputText("") },
      { type: "response.output_text.delta", ...next, delta: following.text, logprobs: [] },
      { type: "response.output_text.done", ...next, text: following.text, logprobs: [] },
      { type: "response.content_part.done", ...next, part: following },
    );
  }
  frames.push(
    { type: "response.output_item.done", output_index: output, item },
    { type: "response.completed", response },
  );
  return sourceFrames(frames.map((frame, sequence_number) => ({ ...frame, sequence_number })));
}

test.each([
  { operation: "chat", fields: official.chatJsonObjectRequest, stream: false },
  { operation: "chat", fields: official.chatJsonObjectRequest, stream: true },
  { operation: "responses", fields: official.responsesJsonObjectRequest, stream: false },
  { operation: "responses", fields: official.responsesJsonObjectRequest, stream: true },
] as const)(
  "symptom: $operation JSON object drops the object constraint when routed to Gemini (stream=$stream)",
  async ({ operation, fields, stream }) => {
    const result = await invokeInference(
      stream
        ? sourceFrames([gemini([{ text: json }], "STOP")])
        : JSON.stringify(gemini([{ text: json }], "STOP")),
      { operation, fields, stream, upstreamKind: "gemini" },
    );
    expect(result.status).toBe(200);
    expect(JSON.parse(result.dispatchedBodies[0]!).generationConfig).toMatchObject({
      responseMimeType: "application/json",
      responseJsonSchema: { type: "object" },
    });
    expect(result.wire).toContain("Paris");
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

test("symptom: Gemini's current responseFormat is rejected before dispatch to Chat", async () => {
  const result = await invokeInference(JSON.stringify(chatResponse({ content: json })), {
    operation: "gemini",
    upstreamConfig: chatUpstream,
    fields: {
      contents: [{ role: "user", parts: [{ text: user.content }] }],
      generationConfig: official.geminiGenerationConfig,
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(JSON.parse(result.dispatchedBodies[0]!).response_format).toEqual({
    type: "json_schema",
    json_schema: { name: "response", schema: official.objectSchema },
  });
  expect(result.finalized).toEqual(["SETTLED"]);
});

test("symptom: Gemini's legacy responseSchema sends OpenAPI enum types and string counts to Chat", async () => {
  const result = await invokeInference(JSON.stringify(chatResponse({ content: json })), {
    operation: "gemini",
    upstreamConfig: chatUpstream,
    fields: {
      contents: [{ role: "user", parts: [{ text: user.content }] }],
      generationConfig: official.geminiLegacyGenerationConfig,
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(JSON.parse(result.dispatchedBodies[0]!).response_format).toEqual({
    type: "json_schema",
    json_schema: {
      name: "response",
      schema: {
        type: "object",
        properties: { cities: { type: "array", minItems: 1, items: { type: ["string", "null"] } } },
        required: ["cities"],
      },
    },
  });
});

test("Gemini's nested legacy schema count stays exact on the Chat wire", async () => {
  const result = await invokeInference(JSON.stringify(chatResponse({ content: json })), {
    operation: "gemini",
    upstreamConfig: chatUpstream,
    fields: {
      contents: [{ role: "user", parts: [{ text: user.content }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: { city: { type: "STRING", maxLength: "9007199254740993" } },
        },
      },
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.dispatchedBodies[0]).toContain('"maxLength":9007199254740993');
});

test("Gemini legacy schema maps ProtoJSON field aliases and omits unset fields", async () => {
  const result = await invokeInference(JSON.stringify(chatResponse({ content: json })), {
    operation: "gemini",
    upstreamConfig: chatUpstream,
    fields: {
      contents: [{ role: "user", parts: [{ text: user.content }] }],
      generation_config: {
        response_mime_type: "application/json",
        response_schema: {
          type: "OBJECT",
          any_of: [{ type: "OBJECT", min_properties: "1e0" }],
          properties: { city: { type: "STRING", min_length: "1e2", maxLength: null } },
          items: null,
          required: null,
        },
      },
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(JSON.parse(result.dispatchedBodies[0]!).response_format.json_schema.schema).toEqual({
    type: "object",
    anyOf: [{ type: "object", minProperties: 1 }],
    properties: { city: { type: "string", minLength: 100 } },
  });
});

test.each(["9007199254740992.5", "9223372036854775808"])(
  "Gemini rejects the invalid legacy int64 count %s before dispatch",
  async (literal) => {
    const result = await invokeInference(JSON.stringify(chatResponse({ content: json })), {
      operation: "gemini",
      upstreamConfig: chatUpstream,
      rawJsonBody: `{"model":"test-chat","contents":[{"role":"user","parts":[{"text":"Hi"}]}],"generationConfig":{"responseMimeType":"application/json","responseSchema":{"type":"OBJECT","properties":{"city":{"type":"STRING","maxLength":${literal}}}}}}`,
    });
    expect(result.status, result.wire).toBe(422);
    expect(JSON.parse(result.wire).error.gateway_code).toBe("conversion_loss");
    expect(result.dispatchedBodies).toHaveLength(0);
  },
);

test.each([
  ["nested JSON without a schema", { responseFormat: { text: { mimeType: "APPLICATION_JSON" } } }],
  ["legacy JSON without a schema", { responseMimeType: "application/json" }],
  [
    "conflicting legacy schemas",
    {
      responseMimeType: "application/json",
      responseSchema: { type: "OBJECT" },
      responseJsonSchema: { type: "array", items: { type: "string" } },
    },
  ],
  [
    "a schema paired with plain text MIME",
    { responseMimeType: "text/plain", responseJsonSchema: official.objectSchema },
  ],
  ["a legacy schema without its MIME", { responseSchema: { type: "OBJECT" } }],
  [
    "two spellings of one legacy count",
    {
      responseMimeType: "application/json",
      responseSchema: { type: "OBJECT", minProperties: "1", min_properties: "2" },
    },
  ],
  [
    "a legacy property order the target cannot enforce",
    {
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: { first: { type: "STRING" }, second: { type: "STRING" } },
        property_ordering: ["second", "first"],
      },
    },
  ],
] as const)("Gemini rejects %s before cross-protocol dispatch", async (_, generationConfig) => {
  const result = await invokeInference(JSON.stringify(chatResponse({ content: json })), {
    operation: "gemini",
    upstreamConfig: chatUpstream,
    fields: { contents: [{ role: "user", parts: [{ text: user.content }] }], generationConfig },
  });
  expect(result.status, result.wire).toBe(422);
  expect(JSON.parse(result.wire).error.gateway_code).toBe("conversion_loss");
  expect(result.dispatchedBodies).toHaveLength(0);
});

test("symptom: Claude receives an empty object schema for unconstrained OpenAI JSON objects", async () => {
  const reply = JSON.stringify({
    id: "msg_fixture",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: "{}" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 7, output_tokens: 3 },
  });
  const result = await invokeInference(reply, {
    upstreamKind: "anthropic",
    fields: official.chatJsonObjectRequest,
  });
  expect(result.status).toBe(422);
  expect(JSON.parse(result.wire).error.code).toBe("conversion_loss");
  expect(result.dispatchedBodies).toHaveLength(0);
});

test.each(["chat", "responses"] as const)(
  "symptom: a prior %s response with a URL citation cannot be replayed on a cross-protocol route",
  async (operation) => {
    const fromChat = operation === "responses";
    const upstreamConfig = fromChat ? chatUpstream : responsesUpstream;
    const reply = fromChat
      ? chatResponse({
          content: text,
          refusal: null,
          annotations: [{ type: citationType, url_citation: citationDetails }],
        })
      : responsesResponse([official.responsesHistory]);
    const fields = fromChat ? { input: user.content, store: false } : { messages: [user] };
    const options = { operation, upstreamConfig };
    const first = await invokeInference(JSON.stringify(reply), { ...options, fields });
    expect(first.status).toBe(200);
    const previous = JSON.parse(first.wire);
    const second = await invokeInference(JSON.stringify(reply), {
      ...options,
      fields: fromChat
        ? { input: [user, ...previous.output, user], store: false }
        : { messages: [user, previous.choices[0].message, user] },
    });
    expect(second.status, second.wire).toBe(200);
    const sent = JSON.parse(second.dispatchedBodies[0]!);
    expect((fromChat ? sent.messages[1] : sent.input[1]).content[0].text).toBe(text);
    expect(second.finalized).toEqual(["SETTLED"]);
  },
);

test.each(["strict", "compat"] as const)(
  "symptom: official Responses assistant history containing phase, logprobs and a URL citation returns 422 (%s)",
  async (conversion_mode) => {
    const result = await invokeInference(JSON.stringify(chatResponse()), {
      operation: "responses",
      upstreamConfig: chatUpstream,
      requestPolicy: { conversion_mode },
      fields: { input: [official.responsesHistory, user], store: false },
    });
    expect(result.status, result.wire).toBe(200);
    expect(JSON.parse(result.dispatchedBodies[0]!).messages).toEqual([
      { role: "assistant", content: [{ type: "text", text }] },
      { role: "user", content: [{ type: "text", text: user.content }] },
    ]);
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: a %s assistant refusal returned by the gateway cannot be replayed in the next turn",
  async (operation) => {
    const request = { role: "user", content: "What is the record?" };
    const fromChat = operation === "responses";
    const upstreamConfig = fromChat ? chatUpstream : responsesUpstream;
    const initial = fromChat ? { input: [request], store: false } : { messages: [request] };
    const first = await invokeInference(
      JSON.stringify(
        fromChat
          ? chatResponse({ content: null, refusal })
          : responsesResponse([responseItem([{ type: "refusal", refusal }])]),
      ),
      { operation, fields: initial, upstreamConfig },
    );
    expect(first.status).toBe(200);
    const previous = JSON.parse(first.wire);
    const followup = fromChat
      ? { input: [request, ...previous.output, user], store: false }
      : { messages: [request, previous.choices[0].message, user] };
    const second = await invokeInference(
      JSON.stringify(
        fromChat ? chatResponse() : responsesResponse([responseItem([outputText(text)])]),
      ),
      { operation, fields: followup, upstreamConfig },
    );
    expect(second.status, second.wire).toBe(200);
    const sent = JSON.parse(second.dispatchedBodies[0]!);
    expect(fromChat ? sent.messages[1] : sent.input[1]).toMatchObject(
      fromChat
        ? { role: "assistant", content: [{ type: "refusal", refusal }] }
        : {
            type: "message",
            role: "assistant",
            id: expect.stringMatching(/^msg_/),
            status: "completed",
            content: [{ type: "refusal", refusal }],
          },
    );
    expect(second.finalized).toEqual(["SETTLED"]);
  },
);

test.each([
  { refusal: "", count: 0 },
  { refusal: "No🙂", count: 3 },
  { refusal: "e\u0301", count: 2 },
  { refusal: "无法提供", count: 4 },
  { refusal: "👩\u200d🔬", count: 3 },
])(
  "symptom: Chat assistant refusal $refusal is omitted from input character metering",
  ({ refusal, count }) => {
    const history = [
      { role: "user", content: "Why?" },
      { role: "assistant", content: "Hi", refusal },
      { role: "assistant", content: null, refusal },
    ];
    expect(requestCharacters("chat", { messages: history })).toBe(6 + 2 * count);
  },
);

test("symptom: Responses history with text and refusals produces an invalid mixed Chat content array", async () => {
  const result = await invokeInference(JSON.stringify(chatResponse()), {
    operation: "responses",
    upstreamConfig: chatUpstream,
    fields: {
      input: [
        responseItem([
          outputText(text),
          { type: "refusal", refusal: "Cannot share. " },
          { type: "refusal", refusal: "It is private." },
          outputText("Here is a summary."),
        ]),
        user,
      ],
      store: false,
    },
  });
  expect(result.status).toBe(200);
  expect(JSON.parse(result.dispatchedBodies[0]!).messages).toEqual([
    {
      role: "assistant",
      content: [{ type: "text", text }],
      refusal: "Cannot share. It is private.",
    },
    { role: "assistant", content: [{ type: "text", text: "Here is a summary." }] },
    { role: "user", content: [{ type: "text", text: user.content }] },
  ]);
  expect(result.finalized).toEqual(["SETTLED"]);
});

test.each([1, 2, 5])(
  "symptom: Responses refusal and commentary split %i Chat tool calls from their results",
  async (count) => {
    const calls = Array.from({ length: count }, (_, index) => ({
      type: "function_call",
      call_id: `call_${index}`,
      name: "lookup",
      arguments: JSON.stringify({ id: index }),
    }));
    const commentary = `Checking ${count} locations.`;
    for (const reverse of [false, true]) {
      const results = calls.map((call, index) => ({
        type: "function_call_output",
        call_id: call.call_id,
        output: `Result ${index}: 🧪`,
      }));
      if (reverse) results.reverse();
      for (let split = 0; split < count; split++) {
        const result = await invokeInference(JSON.stringify(chatResponse()), {
          operation: "responses",
          upstreamConfig: chatUpstream,
          requestPolicy: { conversion_mode: "compat" },
          fields: {
            input: [
              ...(split === 0 ? [responseItem([{ type: "refusal", refusal }])] : []),
              ...calls,
              ...results.slice(0, split),
              { ...responseItem([outputText(commentary)]), phase: "commentary" },
              ...results.slice(split),
              user,
            ],
            store: false,
          },
        });
        if (split > 0) {
          expect(result.status, result.wire).toBe(422);
          expect(result.wire).toContain("conversion_loss");
          expect(result.dispatchedBodies).toHaveLength(0);
          expect(result.holds).toBe(0);
        } else {
          expect(result.status, result.wire).toBe(200);
          expect(JSON.parse(result.dispatchedBodies[0]!).messages).toEqual([
            {
              role: "assistant",
              content: [{ type: "text", text: commentary }],
              refusal,
              tool_calls: calls.map((call) => ({
                id: call.call_id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              })),
            },
            ...results.map((item) => ({
              role: "tool",
              tool_call_id: item.call_id,
              content: item.output,
            })),
            { role: "user", content: [{ type: "text", text: user.content }] },
          ]);
          expect(result.holds).toBe(1);
          expect(result.finalized).toEqual(["SETTLED"]);
        }
      }
    }
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: a replayed %s refusal reaches the upstream without input moderation",
  async (operation) => {
    const part = { type: "refusal", refusal };
    const fromChat = operation === "responses";
    const fields = fromChat
      ? { input: [responseItem([part]), user], store: false }
      : { messages: [{ role: "assistant", content: null, refusal }, user] };
    const result = await invokeInference(
      JSON.stringify(
        fromChat ? chatResponse() : responsesResponse([responseItem([outputText(text)])]),
      ),
      {
        operation,
        fields,
        upstreamConfig: fromChat ? chatUpstream : responsesUpstream,
        outputPolicy: "on_request",
        transformStreamContent: (value) => (value === refusal ? null : value),
      },
    );
    expect(result.wire).toContain("fixture_block");
    expect(result.dispatchedBodies).toHaveLength(0);
  },
);

test.each(["text", "refusal"] as const)(
  "symptom: native Chat forwards blocked %s on a refusal content part",
  async (field) => {
    const blocked = "blocked sample text";
    const part = {
      type: "refusal",
      text: "neutral text",
      refusal: "neutral refusal",
      [field]: blocked,
    };
    const result = await invokeInference(JSON.stringify(chatResponse()), {
      operation: "chat",
      upstreamConfig: chatUpstream,
      fields: { messages: [{ role: "assistant", content: [part] }, user] },
      outputPolicy: "on_request",
      transformStreamContent: (value) => (value === blocked ? null : value),
    });
    expect(result.status).toBe(400);
    expect(JSON.parse(result.wire).error.code).toBe("content_blocked");
    expect(result.dispatchedBodies).toHaveLength(0);
  },
);

test("symptom: a Responses URL citation flushes the moderation tail ahead of later text deltas", async () => {
  const annotation = { ...citation, start_index: 0, end_index: 2 };
  const result = await invokeInference(
    responsesStream(["AB", "CD"], [annotation], { interleave: true }),
    {
      operation: "responses",
      fields: { input: user.content, store: false },
      stream: true,
      upstreamConfig: responsesUpstream,
      outputPolicy: "on_stream_chunk",
      streamPolicyWindowBytes: 1,
      transformStreamContent: (value) => value,
    },
  );
  const frames = jsonFrames(result.wire);
  const deltas = frames.filter((frame) => frame.type === "response.output_text.delta");
  expect(deltas.map((frame) => frame.delta).join("")).toBe("ABCD");
  const added = frames.find((frame) => frame.type === "response.output_text.annotation.added");
  expect(added?.annotation).toEqual(annotation);
  expect(added?.sequence_number).toBeGreaterThan(deltas.at(-1)!.sequence_number);
  expect(frames.at(-1).response.output[0].content[0].text).toBe("ABCD");
  expect(result.finalized).toEqual(["SETTLED"]);
});

test.each([
  { operation: "chat", stream: false },
  { operation: "responses", stream: false },
  { operation: "responses", stream: true },
] as const)(
  "symptom: transforming citation titles corrupts their boundaries in $operation (stream=$stream)",
  async ({ operation, stream }) => {
    const citations = [
      { ...citation, title: "A" },
      { ...citation, title: "B", url: "https://example.org/guide" },
      { ...citation, title: "C", url: "https://example.org/notes" },
    ];
    const result = await invokeInference(
      stream
        ? responsesStream([text], citations)
        : JSON.stringify(responsesResponse([responseItem([outputText(text, citations)])])),
      {
        operation,
        stream,
        fields: operation === "responses" ? { input: user.content } : { messages: [user] },
        upstreamConfig: responsesUpstream,
        outputPolicy: stream ? "on_stream_end" : "on_response",
        transformStreamContent: (value) =>
          value.replace("A", "Revised first").replace("C", "Revised last"),
      },
    );
    const frames = stream ? jsonFrames(result.wire) : [];
    const body = stream ? frames.at(-1).response : JSON.parse(result.wire);
    const responseTitles =
      operation === "chat"
        ? body.choices[0].message.annotations.map(
            (entry: { url_citation: { title: string } }) => entry.url_citation.title,
          )
        : body.output[0].content[0].annotations.map((entry: { title: string }) => entry.title);
    expect(responseTitles).toEqual(["Revised first", "B", "Revised last"]);
    if (stream)
      expect(
        frames
          .filter((frame) => frame.type === "response.output_text.annotation.added")
          .map((frame) => frame.annotation.title),
      ).toEqual(responseTitles);
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

test.each([false, true])(
  "symptom: repeated citation titles can expand beyond the response budget (stream=%s)",
  async (stream) => {
    const citations = Array.from({ length: 12 }, (_, index) => ({
      ...citation,
      title: index === 0 ? "Short title" : "Large title",
      url: `https://example.org/guide/${index}`,
    }));
    const result = await invokeInference(
      stream
        ? responsesStream([text], citations)
        : JSON.stringify(responsesResponse([responseItem([outputText(text, citations)])])),
      {
        operation: "responses",
        stream,
        fields: { input: user.content, store: false },
        upstreamConfig: responsesUpstream,
        outputPolicy: stream ? "on_stream_end" : "on_response",
        transformStreamContent: (value) =>
          value === "Large title"
            ? "x".repeat(192 * 1024)
            : value === "Short title"
              ? "Reviewed"
              : value,
      },
    );
    expect(result.status).toBe(200);
    const frames = stream ? jsonFrames(result.wire) : [];
    const body = stream ? frames.at(-1).response : JSON.parse(result.wire);
    expect(
      body.output[0].content[0].annotations.map((entry: { title: string }) => entry.title),
    ).toEqual(["Reviewed", ...Array<string>(11).fill("")]);
    if (stream) {
      expect(
        frames
          .filter((frame) => frame.type === "response.output_text.annotation.added")
          .map((frame) => frame.annotation.title),
      ).toEqual(["Reviewed", ...Array<string>(11).fill("")]);
    }
    expect(result.finalized).toEqual(["SETTLED"]);
  },
);

test("symptom: public model rewriting leaves less room for approved citation growth", async () => {
  const maxBodyBytes = 1024;
  const providerBody = JSON.stringify({
    ...chatResponse({
      content: text,
      annotations: [{ type: citationType, url_citation: { ...citationDetails, title: "T" } }],
    }),
    model: "x",
  });
  const replacement = "x".repeat(maxBodyBytes - Buffer.byteLength(providerBody) + 1);
  const result = await invokeInference(providerBody, {
    configOverrides: { maxBodyBytes },
    upstreamConfig: chatUpstream,
    outputPolicy: "on_response",
    transformStreamContent: (value) => (value === "T" ? replacement : value),
  });
  expect(result.status).toBe(200);
  expect(Buffer.byteLength(result.wire)).toBeLessThanOrEqual(maxBodyBytes);
  expect(JSON.parse(result.wire).choices[0].message.annotations[0].url_citation.title).toBe("");
  expect(result.finalized).toEqual(["SETTLED"]);
});

test("symptom: expanded Responses text leaves less room in completion frames for citations", async () => {
  const followingText = "Expand this text";
  const updatedText = "x".repeat(200 * 1024);
  const result = await invokeInference(
    responsesStream([text], [{ ...citation, title: "T" }], { followingText }),
    {
      operation: "responses",
      stream: true,
      fields: { input: user.content, store: false },
      upstreamConfig: responsesUpstream,
      outputPolicy: "on_stream_end",
      transformStreamContent: (value) =>
        value === followingText ? updatedText : value === "T" ? "y".repeat(450 * 1024) : value,
    },
  );
  expect(result.status).toBe(200);
  const frames = jsonFrames(result.wire);
  expect(frames.at(-1)?.type).toBe("response.completed");
  const content = frames.at(-1).response.output[0].content;
  expect(content[1].text).toBe(updatedText);
  expect(
    content[0].annotations[0].title,
    "Citation growth cannot consume the second part's budget",
  ).toHaveLength(0);
  expect(result.finalized).toEqual(["SETTLED"]);
});

test("symptom: Chat loses valid body citations when moderation only rewrites reasoning", async () => {
  const result = await invokeInference(
    responsesStream([text], [citation], { reasoning: "Draft reasoning" }),
    {
      stream: true,
      fields: { messages: [user] },
      upstreamConfig: responsesUpstream,
      outputPolicy: "on_stream_chunk",
      streamPolicyWindowBytes: 1,
      transformStreamContent: (value) => value.replace("Draft reasoning", "Reviewed reasoning"),
    },
  );
  const deltas = jsonFrames(result.wire).flatMap((frame) => frame.choices?.[0]?.delta ?? []);
  expect(deltas.map((delta) => delta.reasoning_content ?? "").join("")).toBe("Reviewed reasoning");
  expect(deltas.map((delta) => delta.content ?? "").join("")).toBe(text);
  expect(deltas.flatMap((delta) => delta.annotations ?? [])).toEqual([
    { type: citationType, url_citation: citationDetails },
  ]);
  expect(result.finalized).toEqual(["SETTLED"]);
});

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: a malformed upstream refusal in a converted %s response silently succeeds",
  async (operation) => {
    const fromChat = operation === "responses";
    for (const [stream, fast] of [
      [false, false],
      [true, false],
      [true, true],
    ] as const) {
      for (const malformed of [{ reason: "not a string" }, ["not a string"], false, 0, 41]) {
        const output = responsesResponse([responseItem([{ type: "refusal", refusal: malformed }])]);
        const wire = fromChat
          ? stream
            ? sourceFrames(
                [chat({ refusal: malformed }), { ...chat({}, "stop"), usage: chatUsage }],
                true,
              )
            : JSON.stringify(chatResponse({ content: null, refusal: malformed }))
          : stream
            ? sourceFrames([{ type: "response.completed", response: output }])
            : JSON.stringify(output);
        const result = await invokeInference(wire, {
          operation,
          stream,
          fast,
          upstreamConfig: fromChat ? chatUpstream : responsesUpstream,
          fields: fromChat
            ? { input: user.content }
            : operation === "gemini"
              ? { contents: [{ role: "user", parts: [{ text: user.content }] }] }
              : { messages: [user] },
        });
        if (!stream) expect(result.status).toBe(502);
        expect(result.wire).toContain("invalid_upstream");
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.settledUsages).toEqual([]);
      }
    }
  },
);
