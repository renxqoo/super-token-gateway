import { expect, test } from "bun:test";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";

function convertEvents(
  source: "gemini" | "messages",
  target: "chat" | "gemini" | "messages" | "responses",
  frames: Record<string, unknown>[],
) {
  const translator = new StreamTranslator(
    source,
    target,
    source === "gemini" ? "gemini" : "anthropic",
    "model",
  );
  const chunks = frames.flatMap(
    (body) =>
      translator.consume({
        event: typeof body.type === "string" ? body.type : "message",
        id: "",
        wire: "",
        data: JSON.stringify(body),
      }).chunks,
  );
  return new SSEParser()
    .feed(Buffer.concat([...chunks, ...translator.finalize()]), true)
    .filter((event) => event.data !== "[DONE]")
    .map((event) => JSON.parse(event.data));
}

const geminiCallPart = { functionCall: { id: "call_q", name: "lookup", args: { q: "a" } } };
const geminiToolFinish = {
  candidates: [{ index: 0, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 6 },
};

test.each([true, false])(
  "symptom: Gemini to Chat assigns the tool index after text or loses tool_calls on a separate finish frame (coalesced=%s)",
  (coalesced) => {
    const events = convertEvents("gemini", "chat", [
      {
        ...(coalesced ? geminiToolFinish : {}),
        candidates: [
          {
            index: 0,
            content: { role: "model", parts: [{ text: "first" }, geminiCallPart] },
            ...(coalesced ? { finishReason: "STOP" } : {}),
          },
        ],
      },
      ...(coalesced ? [] : [geminiToolFinish]),
    ]);
    const choices = events.flatMap((event) => event.choices);
    const tools = choices.flatMap((choice) => choice.delta.tool_calls ?? []);
    expect(tools).toEqual([
      {
        index: 0,
        id: "call_q",
        type: "function",
        function: { name: "lookup", arguments: '{"q":"a"}' },
      },
    ]);
    expect(choices.at(-1)?.finish_reason).toBe("tool_calls");
  },
);

test("symptom: a Gemini tool followed by text fails to convert to ordered Messages blocks", () => {
  const events = convertEvents("gemini", "messages", [
    {
      ...geminiToolFinish,
      candidates: [
        {
          index: 0,
          content: { role: "model", parts: [{ text: "first" }, geminiCallPart, { text: "last" }] },
          finishReason: "STOP",
        },
      ],
    },
  ]);
  expect(
    events
      .filter((event) => event.type.startsWith("content_block_"))
      .map((event) => [
        event.type,
        event.index,
        event.content_block?.type ?? event.delta?.text ?? event.delta?.partial_json ?? null,
      ]),
  ).toEqual([
    ["content_block_start", 0, "text"],
    ["content_block_delta", 0, "first"],
    ["content_block_stop", 0, null],
    ["content_block_start", 1, "tool_use"],
    ["content_block_delta", 1, '{"q":"a"}'],
    ["content_block_stop", 1, null],
    ["content_block_start", 2, "text"],
    ["content_block_delta", 2, "last"],
    ["content_block_stop", 2, null],
  ]);
  expect(events.at(-2)?.delta.stop_reason).toBe("tool_use");
  expect(events.at(-1)?.type).toBe("message_stop");
});

test.each(["chat", "gemini"] as const)(
  "symptom: Messages text, tool and following text lose their positions in %s",
  (target) => {
    const events = convertEvents("messages", target, [
      { type: "message_start", message: { id: "remote", usage: { input_tokens: 3 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "first" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "call_q", name: "lookup", input: {} },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"q":"a"}' },
      },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "last" } },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 6 } },
      { type: "message_stop" },
    ]);
    if (target === "chat") {
      const deltas = events.flatMap((event) =>
        event.choices.map((choice: { delta: unknown }) => choice.delta),
      );
      expect(deltas.flatMap((delta) => delta.tool_calls ?? []).map((call) => call.index)).toEqual([
        0, 0,
      ]);
      return;
    }
    expect(
      events.flatMap((event) =>
        event.candidates.flatMap(
          (candidate: { content?: { parts: unknown[] } }) => candidate.content?.parts ?? [],
        ),
      ),
    ).toEqual([{ text: "first" }, geminiCallPart, { text: "last" }]);
    expect(events.at(-1)?.candidates[0].finishReason).toBe("STOP");
  },
);

test("symptom: Gemini text after a tool is merged into an earlier Responses message item", () => {
  const events = convertEvents("gemini", "responses", [
    {
      candidates: [
        { index: 0, content: { role: "model", parts: [{ text: "first" }, geminiCallPart] } },
      ],
    },
    {
      ...geminiToolFinish,
      candidates: [
        { index: 0, content: { role: "model", parts: [{ text: "last" }] }, finishReason: "STOP" },
      ],
    },
  ]);
  expect(
    events
      .filter((event) => event.type === "response.output_item.done")
      .sort((a, b) => a.output_index - b.output_index)
      .map(({ output_index, item }) => [
        output_index,
        item.type === "message" ? item.content[0].text : item.call_id,
      ]),
  ).toEqual([
    [0, "first"],
    [1, "call_q"],
    [2, "last"],
  ]);
});

function receive(translator: StreamTranslator, body: Record<string, unknown>) {
  const chunks = translator.consume({
    event: typeof body.type === "string" ? body.type : "message",
    id: "",
    wire: "",
    data: JSON.stringify(body),
  }).chunks;
  return new SSEParser().feed(Buffer.concat(chunks), true).map((event) => JSON.parse(event.data));
}

test.each(["", "x"])(
  "symptom: fragmented Chat reasoning and content exhaust Responses item indexes (content=%j)",
  (content) => {
    const translator = new StreamTranslator("chat", "responses", "openai", "model", {
      reasoningPath: ["reasoning_content"],
    });
    const emit = (delta: Record<string, unknown>) =>
      receive(translator, { choices: [{ index: 0, delta, finish_reason: null }] });
    for (let i = 0; i < 70; i++) emit({ reasoning_content: "r", content });
    emit({ content: "answer" });
    receive(translator, {
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 80, total_tokens: 83 },
    });
    translator.consume({ event: "message", id: "", wire: "", data: "[DONE]" });
    const terminal = new SSEParser()
      .feed(Buffer.concat(translator.finalize()), true)
      .map((event) => JSON.parse(event.data))
      .find((event) => event.type === "response.completed");
    expect(terminal?.response.output).toMatchObject([
      { type: "reasoning", summary: [{ type: "summary_text", text: "r".repeat(70) }] },
      { type: "message", content: [{ type: "output_text", text: content.repeat(70) + "answer" }] },
    ]);
  },
);

test("symptom: a complete Gemini tool defers unrelated following text until settlement", () => {
  const translator = new StreamTranslator("gemini", "messages", "gemini", "model");
  const tool = receive(translator, {
    candidates: [{ index: 0, content: { role: "model", parts: [geminiCallPart] } }],
  });
  expect(tool.map((event) => event.type)).toEqual([
    "message_start",
    "content_block_start",
    "content_block_delta",
    "content_block_stop",
  ]);
  const text = receive(translator, {
    candidates: [{ index: 0, content: { role: "model", parts: [{ text: "after" }] } }],
  });
  expect(text.at(-1)).toMatchObject({
    type: "content_block_delta",
    index: 1,
    delta: { text: "after" },
  });
});

test("symptom: Anthropic tool stop does not release a complete tool to Gemini", () => {
  const translator = new StreamTranslator("messages", "gemini", "anthropic", "model");
  receive(translator, { type: "message_start", message: { id: "remote" } });
  const incomplete = receive(translator, {
    type: "content_block_start",
    index: 0,
    content_block: { type: "tool_use", id: "call_q", name: "lookup", input: {} },
  });
  expect(incomplete).toEqual([]);
  receive(translator, {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '{"q":"a"}' },
  });
  const complete = receive(translator, { type: "content_block_stop", index: 0 });
  expect(complete.map((event) => event.candidates[0].content.parts[0])).toEqual([geminiCallPart]);
});

test("symptom: continued Chat tool arguments allocate artificial text block indexes in Messages", () => {
  const translator = new StreamTranslator("chat", "messages", "openai", "model");
  const emit = (delta: Record<string, unknown>, reason: string | null = null) =>
    receive(translator, { choices: [{ index: 0, delta, finish_reason: reason }] });
  const argument = (value: string, first = false) => ({
    tool_calls: [
      {
        index: 0,
        ...(first ? { id: "call_q", type: "function" } : {}),
        function: { ...(first ? { name: "lookup" } : {}), arguments: value },
      },
    ],
  });
  emit(argument('{"q":"', true));
  for (let i = 0; i < 128; i++) {
    emit({ content: "x" });
    emit(argument("a"));
  }
  emit(argument('"}'));
  emit({}, "tool_calls");
  receive(translator, {});
  translator.consume({ event: "message", id: "", wire: "", data: "[DONE]" });
  const events = new SSEParser()
    .feed(Buffer.concat(translator.finalize()), true)
    .map((event) => JSON.parse(event.data));
  expect(
    events
      .filter((event) => event.type === "content_block_start")
      .map((event) => [event.index, event.content_block.type]),
  ).toEqual([
    [0, "tool_use"],
    [1, "text"],
  ]);
  expect(events.flatMap((event) => event.delta?.text ?? []).join("")).toBe("x".repeat(128));
});

const responseCall = (index: number) => ({
  type: "response.output_item.added",
  output_index: index,
  item: {
    type: "function_call",
    call_id: `call_${index}`,
    name: "tool",
  },
});
const responseCallDone = (index: number) => ({
  type: "response.output_item.done",
  output_index: index,
});

test("symptom: a pending later tool holds a complete earlier tool and its text", () => {
  const translator = new StreamTranslator("responses", "gemini", "openai", "model");
  const consume = (body: Record<string, unknown>) =>
    translator.consume({
      event: String(body.type),
      data: JSON.stringify(body),
      wire: "",
      id: "",
    });
  consume(responseCall(0));
  const blocked = consume({ type: "response.output_text.delta", output_index: 1, delta: "ready" });
  expect(blocked.chunks).toEqual([]);
  expect(blocked.hasTargetText).toBe(false);
  consume(responseCall(2));

  const emitted = consume(responseCallDone(0));
  expect(emitted.hasTargetText).toBe(true);
  const content = new SSEParser()
    .feed(Buffer.concat(emitted.chunks), true)
    .flatMap(({ data }) => JSON.parse(data).candidates[0].content.parts);
  expect(content).toEqual([
    { functionCall: { id: "call_0", name: "tool", args: {} } },
    { text: "ready" },
  ]);
  const remainder = consume(responseCallDone(2));
  expect(remainder.hasTargetText).toBe(false);
  expect(remainder.chunks).toHaveLength(1);
});

test("symptom: sent tool suffixes keep charging bytes against the next conversion buffer", () => {
  const translator = new StreamTranslator("responses", "gemini", "openai", "model", {
    maxAggregate: 150,
  });
  const text = "a".repeat(50);
  for (const index of [0, 2, 4]) {
    receive(translator, responseCall(index));
    expect(
      receive(translator, {
        type: "response.output_text.delta",
        output_index: index + 1,
        delta: text,
      }),
    ).toEqual([]);
    const emitted = receive(translator, responseCallDone(index));
    expect(emitted.flatMap((event) => event.candidates[0].content.parts).at(-1)).toEqual({ text });
  }
});

test.each(["before next call", "after both start", "later call first"] as const)(
  "released output stops consuming conversion capacity when calls finish %s",
  (completion) => {
    for (const word of ["ab", "茶", "🌿"]) {
      const translator = new StreamTranslator("responses", "gemini", "openai", "model", {
        maxAggregate: 480,
      });
      for (let wave = 0; wave < 6; wave++) {
        const first = 4 * wave;
        const second = first + 2;
        const start = (index: number) => {
          expect(receive(translator, responseCall(index))).toEqual([]);
          const value = word.repeat(22) + "-" + index;
          expect(
            receive(translator, {
              type: "response.output_text.delta",
              output_index: index + 1,
              delta: value,
            }),
          ).toEqual([]);
          return [
            { functionCall: { id: "call_" + index, name: "tool", args: {} } },
            { text: value },
          ];
        };
        const close = (index: number) =>
          receive(translator, responseCallDone(index)).flatMap(
            (event) => event.candidates[0].content.parts,
          );
        const firstOutput = start(first);
        if (completion === "before next call") {
          expect(close(first)).toEqual(firstOutput);
          const secondOutput = start(second);
          expect(close(second)).toEqual(secondOutput);
        } else {
          const secondOutput = start(second);
          if (completion === "later call first") {
            expect(close(second)).toEqual([]);
            expect(close(first)).toEqual([...firstOutput, ...secondOutput]);
          } else {
            expect(close(first)).toEqual(firstOutput);
            expect(close(second)).toEqual(secondOutput);
          }
        }
      }
    }
  },
);
