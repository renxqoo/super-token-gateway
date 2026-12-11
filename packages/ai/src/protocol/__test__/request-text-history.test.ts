import { expect, test } from "bun:test";
import { decodeRequest, encodeRequest } from "../request.ts";

const examples = [
  { source: "chat", target: "responses", field: "messages", type: "text" },
  { source: "responses", target: "chat", field: "input", type: "output_text" },
] as const;

test.each(examples)(
  "compat retains $source history text across different display annotation formats",
  ({ source, target, field, type }) => {
    const body = (annotations: unknown) => ({
      [field]: [{ role: "assistant", content: [{ type, text: "Paris", annotations }] }],
    });
    const mode = { mode: "compat" } as const;
    const expected = encodeRequest(decodeRequest(body(undefined), source, mode), target, "m", mode);
    for (const annotations of [
      null,
      [],
      [{ type: "url_citation", url: "https://example.com", start_index: 0, end_index: 5 }],
      [{ type: "file_citation", file_id: "file_1", filename: "places.txt" }],
    ]) {
      const normalized = decodeRequest(body(annotations), source, mode);
      expect(normalized.droppedFields).toEqual(["content.annotations"]);
      expect(encodeRequest(normalized, target, "m", mode)).toEqual(expected);
    }
  },
);

test.each([
  ["strict", { type: "text", text: "Paris", annotations: [] }, "content.annotations"],
  ["compat", { type: "text", text: "Paris", annotations: "not an array" }, "content.annotations"],
  ["compat", { type: "text", text: "Paris", logprobs: [7] }, "content.logprobs"],
  [
    "compat",
    { type: "image_url", image_url: { url: "https://example.com/x.png" }, annotations: [] },
    "content.annotations",
  ],
] as const)(
  "Chat %s keeps validation of text metadata shapes and non-text parts",
  (mode, part, path) => {
    expect(() =>
      decodeRequest({ messages: [{ role: "assistant", content: [part] }] }, "chat", { mode }),
    ).toThrow(`Cross-protocol conversion cannot preserve ${path}`);
  },
);

test("Chat historical ids, statuses and rendering metadata preserve a complete tool turn", () => {
  const messages = [
    { role: "user", content: "Read the file" },
    {
      role: "assistant",
      content: "Reading",
      tool_calls: [{ id: "call_a", type: "function", function: { name: "read", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "call_a", content: "File data" },
  ];
  const decorated = messages.map((message, i) => ({
    ...message,
    id: "history-" + i,
    status: "complete",
    ...(message.role === "assistant"
      ? {
          annotations: [{ type: "file_citation" }],
          logprobs: { content: [{ token: "Reading", logprob: -0.1 }], refusal: null },
        }
      : {}),
  }));
  const mode = { mode: "compat" } as const;
  const normalized = decodeRequest({ messages: decorated }, "chat", mode);
  expect(new Set(normalized.droppedFields)).toEqual(
    new Set(["message.id", "message.status", "message.logprobs", "message.annotations"]),
  );
  expect(encodeRequest(normalized, "responses", "m", mode)).toEqual(
    encodeRequest(decodeRequest({ messages }, "chat", mode), "responses", "m", mode),
  );
  expect(() => decodeRequest({ messages: decorated }, "chat")).toThrow("message.id");
});

test("Anthropic historical citations retain the text in a cross-protocol request", () => {
  const body = {
    messages: [
      { role: "user", content: "Where?" },
      {
        role: "assistant",
        content: [{ type: "text", text: "Paris", citations: [{ type: "char_location" }] }],
      },
    ],
  };
  const mode = { mode: "compat" } as const;
  const normalized = decodeRequest(body, "messages", mode);
  expect(normalized.droppedFields).toEqual(["content.citations"]);
  expect(encodeRequest(normalized, "chat", "m", mode)).toMatchObject({
    messages: [
      { role: "user", content: [{ type: "text", text: "Where?" }] },
      { role: "assistant", content: [{ type: "text", text: "Paris" }] },
    ],
  });
  expect(() => decodeRequest(body, "messages")).toThrow("content.citations");
});
