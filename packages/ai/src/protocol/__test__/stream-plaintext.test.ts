import { expect, test } from "bun:test";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";
import { TokenizerOutputCapture } from "../plaintext.ts";
import { estimateTokensFromPlaintext, type PlaintextStats } from "../../index.ts";
import { observeCompletionsPlaintext } from "../plaintext.ts";

function feedEvents(translator: StreamTranslator, raw: string) {
  const parser = new SSEParser();
  for (const event of parser.feed(new TextEncoder().encode(raw), true)) {
    translator.consume(event);
  }
}

test("StreamTranslator counts ASCII, CJK, reasoning, and tool deltas across chat, responses, messages, and gemini", () => {
  const chat = new StreamTranslator("chat", "chat", "openai", "m", {
    reasoningPath: ["reasoning_content"],
  });
  feedEvents(
    chat,
    'data: {"choices":[{"index":0,"delta":{"reasoning_content":"思考","content":"hello"}}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"calc","arguments":"{\\"x\\":1}"}}]}}]}\n\n',
  );
  expect(chat.observedOutput).toEqual({ asciiChars: 16, nonAsciiChars: 2, chunks: 4 });
  expect(
    estimateTokensFromPlaintext(chat.observedOutput.asciiChars, chat.observedOutput.nonAsciiChars),
  ).toBe(6);
  expect(estimateTokensFromPlaintext(0, 0)).toBe(1);
  expect(estimateTokensFromPlaintext(1, 0)).toBe(1);
  expect(estimateTokensFromPlaintext(5, 0)).toBe(2);
  expect(estimateTokensFromPlaintext(3, 2)).toBe(3);
  expect(estimateTokensFromPlaintext(0, 3)).toBe(3);

  const responses = new StreamTranslator("responses", "chat", "openai", "m");
  feedEvents(
    responses,
    'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","output_index":0,"delta":"plan"}\n\n' +
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","output_index":1,"delta":"你好"}\n\n' +
      'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":2,"item":{"type":"function_call","call_id":"fc1","name":"go"}}\n\n' +
      'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","output_index":2,"delta":"{}"}\n\n',
  );
  expect(responses.observedOutput).toEqual({ asciiChars: 8, nonAsciiChars: 2, chunks: 4 });

  const messages = new StreamTranslator("messages", "messages", "anthropic", "m");
  feedEvents(
    messages,
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"想"}}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"world"}}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"a\\":1}"}}\n\n',
  );
  expect(messages.observedOutput).toEqual({ asciiChars: 12, nonAsciiChars: 1, chunks: 3 });

  const gemini = new StreamTranslator("gemini", "gemini", "gemini", "m");
  feedEvents(
    gemini,
    'data: {"candidates":[{"index":0,"content":{"role":"model","parts":[{"thought":true,"text":"思"},{"text":"ok"}]}}]}\n\n',
  );
  expect(gemini.observedOutput).toEqual({ asciiChars: 2, nonAsciiChars: 1, chunks: 2 });
});

test("SSE byte boundaries preserve observed output and distinguish a temporary zero from final usage", () => {
  const encode = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n";
  const partial =
    encode({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 0 } }) +
    encode({
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: "你好",
          },
        },
      ],
    });
  const final =
    encode({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) +
    encode({
      choices: [],
      usage: { prompt_tokens: 9, completion_tokens: 2 },
    }) +
    "data: [DONE]\n\n";
  const encoder = new TextEncoder();
  const bytes = encoder.encode(partial + final);
  const finalStart = encoder.encode(partial).byteLength;
  for (const target of ["chat", "responses", "messages"] as const) {
    for (let cut = 0; cut <= bytes.length; cut++) {
      const translator = new StreamTranslator("chat", target, "openai", "billing-model");
      const parser = new SSEParser();
      for (const frame of parser.feed(bytes.subarray(0, cut))) translator.consume(frame);
      const detail = target + " byte " + cut;
      if (cut <= finalStart) {
        expect(translator.finalOutputUsage, detail).toBe(false);
      }
      for (const frame of parser.feed(bytes.subarray(cut), true)) translator.consume(frame);
      translator.assertComplete();
      expect(translator.observedOutput, detail).toEqual({
        asciiChars: 0,
        nonAsciiChars: 2,
        chunks: 1,
      });
      expect(translator.finalOutputUsage, detail).toBe(true);
      expect(translator.usage, detail).toMatchObject({ input_tokens: "9", output_tokens: "2" });
    }
  }
});

test("interleaved text and tools keep their sequence identities for every delta split", () => {
  const text = "hello你好";
  const args = '{"x":42}';
  for (let textSplit = 0; textSplit <= text.length; textSplit++) {
    for (let argSplit = 0; argSplit <= args.length; argSplit++) {
      const translator = new StreamTranslator("chat", "chat", "openai", "m", {
        reasoningPath: ["reasoning_content"],
      });
      const capture = new TokenizerOutputCapture();
      translator.observedOutput.capture = capture;
      for (const delta of [
        { content: text.slice(0, textSplit), reasoning_content: "plan" },
        {
          tool_calls: [
            { index: 4, function: { name: "lookup", arguments: args.slice(0, argSplit) } },
          ],
        },
        { tool_calls: [{ index: 5, function: { name: "log", arguments: "{}" } }] },
        { content: text.slice(textSplit) },
        { tool_calls: [{ index: 4, function: { arguments: args.slice(argSplit) } }] },
      ]) {
        feedEvents(translator, `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`);
      }
      const actual = capture.output()!;
      expect(actual).toHaveLength(6);
      expect(actual).toContainEqual({ kind: "reasoning", index: 0, part: 0, text: "plan" });
      expect(actual).toContainEqual({ kind: "text", index: 0, part: 0, text });
      expect(actual).toContainEqual({ kind: "tool_name", index: 0, part: 4, text: "lookup" });
      expect(actual).toContainEqual({ kind: "tool_arguments", index: 0, part: 4, text: args });
      expect(actual).toContainEqual({ kind: "tool_name", index: 0, part: 5, text: "log" });
      expect(actual).toContainEqual({ kind: "tool_arguments", index: 0, part: 5, text: "{}" });
    }
  }
});

test("capture drops partial sequences after overflowing or receiving an unsupported audio delta", () => {
  for (const invalid of [{ audio: { data: "a" } }, { content: "x".repeat(128 * 1024) }]) {
    const translator = new StreamTranslator("chat", "chat", "openai", "m", {
      reasoningPath: ["reasoning_content"],
    });
    const capture = new TokenizerOutputCapture();
    translator.observedOutput.capture = capture;
    const frame = (delta: Record<string, unknown>) =>
      `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`;
    feedEvents(translator, frame({ content: "before" }));
    feedEvents(translator, frame(invalid));
    feedEvents(translator, frame({ content: "after" }));
    expect(capture.output()).toBeUndefined();
    expect(translator.observedOutput.chunks).toBeGreaterThanOrEqual(2);
  }
});

test("Chat finish evidence is explicit and a contradiction invalidates the stream and its evidence", () => {
  for (const reasons of [
    [],
    ["stop"],
    ["length"],
    ["stop", "length"],
    ["length", "stop", "stop"],
  ]) {
    const capture = new TokenizerOutputCapture();
    const translator = new StreamTranslator("chat", "chat", "openai", "m", {
      reasoningPath: ["reasoning_content"],
    });
    translator.observedOutput.capture = capture;
    feedEvents(translator, 'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n');
    const readFinishReasons = () => {
      for (const reason of reasons) {
        feedEvents(
          translator,
          `data: ${JSON.stringify({ choices: [{ index: 0, finish_reason: reason }] })}\n\n`,
        );
      }
    };
    if (new Set(reasons).size > 1) {
      expect(readFinishReasons).toThrow(
        expect.objectContaining({ code: "unexpected_trailing_event" }),
      );
      expect(translator.failed).toBe(true);
    } else readFinishReasons();
    const expected = reasons.length === 1 ? [{ index: 0, reason: reasons[0]! }] : [];
    expect(capture.chatFinishReasons(), JSON.stringify(reasons)).toEqual(expected);
  }
});

test("symptom: Chat content after stop leaves stale finish evidence for token counting", () => {
  const capture = new TokenizerOutputCapture();
  const translator = new StreamTranslator("chat", "chat", "openai", "m", {
    reasoningPath: ["reasoning_content"],
  });
  translator.observedOutput.capture = capture;
  expect(() =>
    feedEvents(
      translator,
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"plan"}}]}\n\n' +
        'data: {"choices":[{"index":0,"finish_reason":"stop"}]}\n\n' +
        'data: {"choices":[{"index":0,"delta":{"content":"late"}}]}\n\n',
    ),
  ).toThrow(expect.objectContaining({ code: "unexpected_trailing_event" }));
  expect(translator.failed).toBe(true);
});

test("Chat reasoning after visible text discards sequences that cannot be reconstructed", () => {
  const capture = new TokenizerOutputCapture("chat");
  const translator = new StreamTranslator("chat", "chat", "openai", "m", {
    reasoningPath: ["reasoning_content"],
  });
  translator.observedOutput.capture = capture;
  feedEvents(
    translator,
    'data: {"choices":[{"index":0,"delta":{"content":"visible"}}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"late"}}]}\n\n',
  );
  expect(capture.output()).toBeUndefined();
});

test("Chat meters reasoning before text when both arrive in one frame", () => {
  const capture = new TokenizerOutputCapture("chat");
  const translator = new StreamTranslator("chat", "chat", "openai", "m", {
    reasoningPath: ["reasoning_content"],
  });
  translator.observedOutput.capture = capture;
  feedEvents(
    translator,
    'data: {"choices":[{"index":0,"delta":{"content":"answer","reasoning_content":"plan"},"finish_reason":"stop"}]}\n\n',
  );
  expect(capture.output()).toEqual([
    { kind: "reasoning", index: 0, part: 0, text: "plan" },
    { kind: "text", index: 0, part: 0, text: "answer" },
  ]);
  expect(capture.chatFinishReasons()).toEqual([{ index: 0, reason: "stop" }]);
});

test("Completions chunks count each choice's text as output plaintext", () => {
  const stats: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  observeCompletionsPlaintext(stats, { choices: [{ index: 0, text: "héllo" }] });
  observeCompletionsPlaintext(stats, { choices: [{ index: 0, text: "" }], usage: {} });
  observeCompletionsPlaintext(stats, { id: "no-choices" });
  expect(stats).toEqual({ asciiChars: 4, nonAsciiChars: 1, chunks: 1 });
});

test("a Gemini function call without args counts its name and an empty argument object", () => {
  const translator = new StreamTranslator("gemini", "gemini", "gemini", "m");
  translator.consume({
    event: "message",
    id: "",
    wire: "",
    data: JSON.stringify({
      candidates: [
        { index: 0, content: { role: "model", parts: [{ functionCall: { name: "now" } }] } },
      ],
    }),
  });
  expect(translator.observedOutput).toEqual({ asciiChars: 5, nonAsciiChars: 0, chunks: 2 });
});
