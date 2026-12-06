import { expect, test } from "bun:test";
import { decodeRequest, encodeRequest } from "../request.ts";

type Json = Record<string, unknown>;
type Target = "chat" | "messages" | "responses" | "gemini";

const PNG = "iVBORw0KGgo=";

function chatToolTurn(message: Json): Json {
  return {
    messages: [
      { role: "user", content: "question" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "t1", type: "function", function: { name: "lookup", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "t1", ...message },
    ],
  };
}

function convertResult(message: Json, target: Target): unknown {
  const body = encodeRequest(decodeRequest(chatToolTurn(message), "chat"), target, "test-model");
  if (target === "responses") return ((body.input as Json[]).at(-1) as Json).output;
  if (target === "messages") {
    const last = (body.messages as Json[]).at(-1)!;
    return (last.content as Json[])[0]!.content;
  }
  const last = (body.contents as Json[]).at(-1)!;
  const response = (last.parts as Json[])[0]!.functionResponse as Json;
  return (response.response as Json).result;
}

function geminiCalls(results: { name: string; response: Json }[], withCalls: boolean): Json {
  return {
    contents: [
      { role: "user", parts: [{ text: "question" }] },
      ...(withCalls
        ? [
            {
              role: "model",
              parts: results.map((_, n) => ({ functionCall: { name: "lookup", args: { n } } })),
            },
          ]
        : []),
      { role: "user", parts: results.map((result) => ({ functionResponse: result })) },
    ],
  };
}

const geminiResults = [
  { name: "lookup", response: { v: 1 } },
  { name: "lookup", response: { v: 2 } },
];

test("symptom: parallel Gemini calls without IDs share one tool call ID in Chat", () => {
  const body = encodeRequest(
    decodeRequest(geminiCalls(geminiResults, true), "gemini"),
    "chat",
    "test-model",
  );
  const messages = body.messages as Json[];
  const calls = messages.find((message) => message.role === "assistant")!.tool_calls as Json[];
  const results = messages.filter((message) => message.role === "tool");
  expect(new Set(calls.map((call) => call.id)).size).toBe(2);
  expect(results.map((result) => [result.tool_call_id, result.content])).toEqual([
    [calls[0]!.id, '{"v":1}'],
    [calls[1]!.id, '{"v":2}'],
  ]);
});

test("symptom: a Gemini object result becomes invalid Messages tool content", () => {
  const body = encodeRequest(
    decodeRequest(geminiCalls(geminiResults, true), "gemini"),
    "messages",
    "test-model",
  );
  const results = (body.messages as Json[]).at(-1)!.content as Json[];
  expect(results.map((result) => [result.type, result.content])).toEqual([
    ["tool_result", '{"v":1}'],
    ["tool_result", '{"v":2}'],
  ]);
});

test.each(["chat", "messages", "responses"] as const)(
  "symptom: a Gemini result without a matching call reaches %s without a call ID",
  (target) => {
    const request = decodeRequest(geminiCalls([geminiResults[0]!], false), "gemini");
    expect(() => encodeRequest(request, target, "test-model")).toThrow(
      expect.objectContaining({ status: 422, code: "conversion_loss" }),
    );
  },
);

test("symptom: Chat text parts in a tool result reach Responses as serialized JSON", () => {
  const content = [
    { type: "text", text: "first" },
    { type: "text", text: "second" },
  ];
  expect(convertResult({ content }, "responses")).toBe("first\nsecond");
});

test.each(
  (["messages", "responses", "gemini"] as const).flatMap((target) => [
    { target, name: "missing", message: {} },
    { target, name: "null", message: { content: null } },
  ]),
)(
  "a Chat tool result with $name content becomes an empty $target result",
  ({ target, message }) => {
    expect(convertResult(message, target)).toBe("");
  },
);

const image = {
  content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } }],
};

test.each([
  {
    target: "messages" as const,
    expected: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }],
  },
  {
    target: "responses" as const,
    expected: [{ type: "input_image", image_url: `data:image/png;base64,${PNG}` }],
  },
])("a Chat tool result image is kept as an image in $target", ({ target, expected }) => {
  expect(convertResult(image, target)).toEqual(expected);
});

test("symptom: a Messages tool result with an image also carries a plaintext content field", () => {
  const request = decodeRequest(
    {
      messages: [
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "t1", name: "lookup", input: {} }],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [
                { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
              ],
            },
          ],
        },
      ],
    },
    "messages",
  );
  const result = request.messages.at(-1)?.parts[0];
  expect(result).toMatchObject({
    type: "result",
    id: "t1",
    blocks: [{ type: "image", url: `data:image/png;base64,${PNG}`, mime: "image/png" }],
  });
  expect(result).not.toHaveProperty("content");
});

const audio = {
  content: [{ type: "input_audio", input_audio: { data: "AA==", format: "wav" } }],
};

test.each([
  { name: "audio", message: audio, target: "messages" as const },
  { name: "audio", message: audio, target: "responses" as const },
  { name: "audio", message: audio, target: "gemini" as const },
  { name: "an image", message: image, target: "gemini" as const },
])("a Chat tool result with $name is rejected for $target", ({ message, target }) => {
  expect(() => convertResult(message, target)).toThrow(
    expect.objectContaining({ status: 422, code: "conversion_loss" }),
  );
});
