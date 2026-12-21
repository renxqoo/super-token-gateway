import { expect, test } from "bun:test";
import { hasSseText, SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";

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
  const wire = Buffer.concat([...chunks, ...translator.finalize()]);
  return { wire, observed: translator.observedOutput, usage: translator.usage };
}

const textPart = (text: string) => ({ type: "text", text });

test.each(["messages", "gemini", "responses"] as const)(
  "symptom: Chat text parts disappear when a stream is converted to %s",
  (target) => {
    const parts = ["first", " 雪", "first", "\n🙂"];
    for (let split = 0; split < 1 << (parts.length - 1); split++) {
      const groups: string[][] = [[]];
      for (const [index, part] of parts.entries()) {
        groups.at(-1)!.push(part);
        if ((split & (1 << index)) !== 0) groups.push([]);
      }
      const contents = groups.map((group, i) =>
        i % 2 === 0 ? group.map(textPart) : group.join(""),
      );
      const { wire } = convertChatContent(target, contents);
      let visible = "";
      for (const event of new SSEParser().feed(wire, true)) {
        if (event.data === "[DONE]") continue;
        const frame = JSON.parse(event.data);
        if (target === "messages") {
          if (frame.type === "content_block_start" && frame.content_block.type === "text")
            visible += frame.content_block.text;
          if (frame.type === "content_block_delta" && frame.delta.type === "text_delta")
            visible += frame.delta.text;
        } else if (target === "responses") {
          if (frame.type === "response.output_text.delta") visible += frame.delta;
        } else {
          for (const item of frame.candidates?.[0]?.content?.parts ?? [])
            if (typeof item.text === "string") visible += item.text;
        }
      }
      expect(visible, `${target} / split ${split}`).toBe(parts.join(""));
    }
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

test("property: splitting Unicode text into Chat parts preserves the observed plaintext estimate", () => {
  for (const source of ["A雪𝄞🌍e", "x\u0301中文", "plain", "🌍🎵"]) {
    const points = Array.from(source);
    const baseline = convertChatContent("chat", [source]).observed;
    const ascii = points.filter((point) => point.codePointAt(0)! < 128).length;
    for (let cut = 0; cut <= points.length; cut++) {
      const pieces = [points.slice(0, cut).join(""), points.slice(cut).join("")].filter(Boolean);
      for (const stream of [pieces, [pieces.map(textPart)]]) {
        expect(convertChatContent("chat", stream).observed, `${source} / ${cut}`).toMatchObject({
          asciiChars: ascii,
          nonAsciiChars: baseline.nonAsciiChars,
          chunks: pieces.length,
        });
      }
    }
  }
});

test.each([
  { name: "a text part", content: [textPart("first")], expected: true },
  { name: "an empty text part", content: [textPart("")], expected: false },
  { name: "a thinking part", content: [{ type: "thinking", thinking: [] }], expected: false },
])("symptom: first text timing ignores Chat content sent as $name", ({ content, expected }) => {
  const data = JSON.stringify({ choices: [{ index: 0, delta: { content } }] });
  expect(hasSseText({ event: "message", id: "", wire: "", data }, "chat")).toBe(expected);
});

test("Chat first-text detection considers every choice and ignores metadata-only choices", () => {
  for (const visible of [" ", "雪", "🌍"]) {
    for (let mask = 0; mask < 8; mask++) {
      const choices = Array.from({ length: 3 }, (_, index) => ({
        index,
        delta: {
          reasoning_content: "plan",
          content: (mask & (1 << index)) !== 0 ? [textPart(""), textPart(visible)] : [textPart("")],
        },
      }));
      const data = JSON.stringify({ choices });
      expect(
        hasSseText({ event: "message", id: "", wire: "", data }, "chat"),
        `${visible} / ${mask}`,
      ).toBe(mask !== 0);
    }
  }
});
