import { expect, test } from "bun:test";
import { hasSseText, StreamTranslator } from "../index.ts";

function convertChatContent(
  target: "chat" | "messages" | "gemini" | "responses",
  contents: readonly unknown[],
) {
  const translator = new StreamTranslator("chat", target, "openai", "model");
  const frames = [
    { choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
    ...contents.map((content) => ({
      choices: [{ index: 0, delta: { content }, finish_reason: null }],
    })),
    {
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    },
  ];
  const chunks = [...frames.map((body) => JSON.stringify(body)), "[DONE]"].flatMap(
    (data) =>
      translator.consume({ event: "message", id: "", wire: `data: ${data}\n\n`, data }).chunks,
  );
  const wire = Buffer.concat([...chunks, ...translator.finalize()]).toString();
  return { wire, observed: translator.observedOutput, usage: translator.usage };
}

const textPart = (text: string) => ({ type: "text", text });

test.each(["messages", "gemini", "responses"] as const)(
  "symptom: Chat text parts disappear when a stream is converted to %s",
  (target) => {
    const { wire } = convertChatContent(target, [
      [textPart("first"), textPart(" second")],
      " third",
      [textPart(" fourth")],
    ]);
    const positions = ["first", " second", " third", " fourth"].map((text) => wire.indexOf(text));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
  },
);

test.each(["messages", "gemini", "responses"] as const)(
  "symptom: a Chat content part that cannot be expressed in %s is dropped from a stream",
  (target) => {
    expect(() =>
      convertChatContent(target, [[{ type: "thinking", thinking: [textPart("plan")] }]]),
    ).toThrow(expect.objectContaining({ code: "conversion_loss", status: 502 }));
  },
);

test("symptom: Chat text parts are missing from the observed stream output", () => {
  const plain = convertChatContent("chat", ["first", " second"]);
  const parts = convertChatContent("chat", [[textPart("first"), textPart(" second")]]);
  expect(plain.observed.chunks).toBe(2);
  expect(parts.observed).toMatchObject({
    chunks: plain.observed.chunks,
    asciiChars: 12,
    nonAsciiChars: 0,
  });
});

test.each([
  { name: "a text part", content: [textPart("first")], expected: true },
  { name: "an empty text part", content: [textPart("")], expected: false },
  { name: "a thinking part", content: [{ type: "thinking", thinking: [] }], expected: false },
])("symptom: first text timing ignores Chat content sent as $name", ({ content, expected }) => {
  const data = JSON.stringify({ choices: [{ index: 0, delta: { content } }] });
  expect(hasSseText({ event: "message", id: "", wire: "", data }, "chat")).toBe(expected);
});
