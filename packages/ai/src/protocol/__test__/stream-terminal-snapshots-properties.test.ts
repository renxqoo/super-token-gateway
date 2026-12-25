import { expect, test } from "bun:test";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";
import { TokenizerOutputCapture } from "../plaintext.ts";

function consume(translator: StreamTranslator, frame: Record<string, unknown>) {
  const data = JSON.stringify(frame);
  return translator.consume({ event: String(frame.type ?? "message"), id: "", data, wire: "" });
}

function terminal(output: unknown[]) {
  return {
    type: "response.completed",
    response: {
      status: "completed",
      output,
      usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
    },
  };
}

function convert(translator: StreamTranslator, frames: Record<string, unknown>[]) {
  const chunks = frames.flatMap((frame) => consume(translator, frame).chunks);
  return new SSEParser().feed(Buffer.concat([...chunks, ...translator.finalize()]), true);
}

const targets = ["chat", "messages", "gemini"] as const;

test.each(targets)(
  "symptom: Responses terminal output forgets already delivered text, reasoning, or tools in %s",
  (target) => {
    const evidence = [
      [
        { type: "response.output_text.delta", delta: "already visible" },
        { type: "message", content: [{ type: "output_text", text: "already visible" }] },
      ],
      [
        { type: "response.reasoning_summary_text.delta", delta: "already visible" },
        { type: "reasoning", summary: [{ type: "summary_text", text: "already visible" }] },
      ],
      [
        {
          type: "response.output_item.added",
          item: { type: "function_call", call_id: "call_one", name: "lookup", arguments: "{}" },
        },
        { type: "function_call", call_id: "call_one", name: "lookup", arguments: "{}" },
      ],
    ] as const;
    for (const [delta, item] of evidence) {
      for (const outputIndex of [0, 1, 2]) {
        const padding = Array.from({ length: outputIndex }, () => ({
          type: "message",
          content: [],
        }));
        const frame = { ...delta, output_index: outputIndex };
        const valid = new StreamTranslator("responses", target, "openai", "m");
        consume(valid, frame);
        consume(valid, terminal([...padding, item]));
        expect(valid.terminal).toBe(true);
        const invalid = new StreamTranslator("responses", target, "openai", "m");
        consume(invalid, frame);
        expect(() => consume(invalid, terminal(padding))).toThrow(
          expect.objectContaining({ status: 502, code: "conversion_loss" }),
        );
      }
    }
  },
);

test.each([...targets, "responses"] as const)(
  "symptom: redacted Anthropic reasoning leaves an apparently complete tokenizer capture for %s",
  (target) => {
    for (const index of [0, 1, 3]) {
      const translator = new StreamTranslator("messages", target, "anthropic", "m");
      const capture = new TokenizerOutputCapture("messages");
      translator.observedOutput.capture = capture;
      consume(translator, {
        type: "content_block_start",
        index: index + 1,
        content_block: { type: "text", text: "visible" },
      });
      expect(capture.output()?.map(({ text }) => text)).toEqual(["visible"]);
      consume(translator, {
        type: "content_block_start",
        index,
        content_block: { type: "redacted_thinking", data: "opaque" },
      });
      expect(capture.output()).toBeUndefined();
    }
  },
);

test.each(targets)(
  "property: a Responses terminal snapshot preserves tool calls, reasoning, and exact arguments in %s across preceding frame subsets",
  (target) => {
    const reasoning = {
      type: "reasoning",
      summary: [{ type: "summary_text", text: "planned, then completed" }],
    };
    const call = {
      type: "function_call",
      call_id: "call_ready",
      name: "finish_work",
      arguments: '{"task":9007199254740993}',
    };
    for (const preceding of [
      [],
      [
        { type: "response.reasoning_summary_text.delta", output_index: 0, delta: "planned, " },
        { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } },
        { type: "response.function_call_arguments.delta", output_index: 1, delta: '{"task":' },
      ],
      [
        {
          type: "response.reasoning_summary_text.delta",
          output_index: 0,
          delta: "planned, then completed",
        },
        { type: "response.output_item.done", output_index: 1, item: call },
      ],
    ]) {
      const events = convert(new StreamTranslator("responses", target, "openai", "m"), [
        ...preceding,
        terminal([reasoning, call]),
      ]);
      const chatDeltas = events
        .filter(({ data }) => data !== "[DONE]")
        .map(({ data }) => JSON.parse(data).choices?.[0]?.delta ?? {});
      const reasons = events.flatMap(({ data }) => {
        if (data === "[DONE]") return [];
        const frame = JSON.parse(data);
        if (target === "messages") return frame.delta?.thinking ?? [];
        if (target === "gemini")
          return (
            frame.candidates?.[0]?.content?.parts
              ?.filter((part: { thought?: boolean }) => part.thought)
              .map((part: { text: string }) => part.text) ?? []
          );
        return frame.choices?.[0]?.delta?.reasoning_content ?? [];
      });
      expect(reasons.join("")).toBe("planned, then completed");
      const wire = events.map(({ data }) => data).join("\n");
      expect(wire.match(/finish_work/g) ?? []).toHaveLength(1);
      expect(wire.match(/call_ready/g) ?? []).toHaveLength(1);
      expect(wire.match(/9007199254740993/g) ?? []).toHaveLength(1);
      if (target === "chat") {
        const args = chatDeltas
          .flatMap((delta) => delta.tool_calls ?? [])
          .map((entry) => entry.function.arguments)
          .join("");
        expect(args).toBe(call.arguments);
      }
    }
  },
);

test.each(targets)(
  "property: unsupported terminal Responses items and content fail conversion to %s instead of disappearing",
  (target) => {
    for (const output of [
      [{ type: "unexpected_tool" }],
      [{ type: "message", content: [{ type: "unexpected_content" }] }],
    ]) {
      const translator = new StreamTranslator("responses", target, "openai", "m");
      expect(() => consume(translator, terminal(output))).toThrow(
        expect.objectContaining({ status: 502, code: "conversion_loss" }),
      );
    }
  },
);

test.each(targets)(
  "symptom: an empty Responses terminal text snapshot silently erased streamed text in %s",
  (target) => {
    for (const chunks of [["already delivered"], ["雪", "🙂"], ["0", "1", "2"]]) {
      const snapshot = (text: string) =>
        terminal([{ type: "message", content: [{ type: "output_text", text }] }]);
      const deltas = chunks.map((delta) => ({
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        delta,
      }));
      for (const content of [chunks.join(""), ""]) {
        const translator = new StreamTranslator("responses", target, "openai", "m");
        for (const frame of deltas) consume(translator, frame);
        const finish = () => consume(translator, snapshot(content));
        if (content) expect(finish().terminal).toBe(true);
        else
          expect(finish).toThrow(expect.objectContaining({ status: 502, code: "conversion_loss" }));
      }
    }
  },
);

test.each(targets)(
  "symptom: missing or empty Responses terminal reasoning silently erases streamed reasoning in %s",
  (target) => {
    for (const reasoning of [
      { summary: [] },
      { content: [{ type: "reasoning_text", text: "different" }] },
      { summary: null },
    ]) {
      const translator = new StreamTranslator("responses", target, "openai", "m");
      consume(translator, {
        type: "response.reasoning_summary_text.delta",
        output_index: 0,
        delta: "planning",
      });
      expect(() => consume(translator, terminal([{ type: "reasoning", ...reasoning }]))).toThrow(
        expect.objectContaining({ status: 502, code: "conversion_loss" }),
      );
    }
  },
);

test.each(["messages", "gemini"] as const)(
  "property: Responses content state is bounded for %s despite reusing one output index",
  (target) => {
    const translator = new StreamTranslator("responses", target, "openai", "m");
    for (let i = 0; i < 128; i++) {
      consume(translator, {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 2 * i,
        delta: "x",
      });
    }
    for (const index of [60, 90, 120]) {
      consume(translator, {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: index,
        delta: "same lane",
      });
    }
    expect(() =>
      consume(translator, {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 256,
        delta: "overflow",
      }),
    ).toThrow(expect.objectContaining({ status: 502, code: "conversion_limit" }));
  },
);

test("property: anonymous Gemini calls with distinct signatures survive independently and repeated snapshots stay idempotent", () => {
  for (const replicas of [1, 2, 5]) {
    for (const count of [2, 3, 7]) {
      const translator = new StreamTranslator("gemini", "chat", "gemini", "m");
      const functionCall = { name: "same_tool", args: { q: "same" } };
      const frames = Array.from({ length: count }, (_, i) => ({
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: [
                {
                  functionCall,
                  thoughtSignature: Buffer.from(`signed-call-${i}`).toString("base64"),
                },
              ],
            },
          },
        ],
      })).flatMap((frame) => Array.from({ length: replicas }, () => frame));
      const events = convert(translator, [
        ...frames,
        {
          candidates: [{ index: 0, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 },
        },
      ]);
      const calls = events
        .filter(({ data }) => data !== "[DONE]")
        .flatMap(({ data }) => JSON.parse(data).choices[0]?.delta?.tool_calls ?? []);
      expect(calls).toHaveLength(count);
      expect(new Set(calls.map((call) => call.id)).size).toBe(count);
      expect(calls.map((call) => call.function.name)).toEqual(Array(count).fill("same_tool"));
    }
  }
});

test.each(targets)(
  "property: a terminal Responses snapshot cannot contradict a streamed tool in %s",
  (target) => {
    const call = {
      type: "function_call",
      call_id: "call_ready",
      name: "finish_work",
      arguments: '{"task":9007199254740993}',
    };
    for (const changed of [
      { ...call, arguments: "" },
      { ...call, arguments: '{"task":9007199254740992}' },
      { ...call, name: "other_work" },
      { ...call, call_id: "call_other" },
    ]) {
      for (const event of ["response.output_item.added", "response.output_item.done"]) {
        const translator = new StreamTranslator("responses", target, "openai", "m");
        consume(translator, { type: event, output_index: 0, item: call });
        expect(() => consume(translator, terminal([changed]))).toThrow(
          expect.objectContaining({ status: 502, code: "conversion_loss" }),
        );
      }
    }
  },
);

test.each(["messages", "gemini"] as const)(
  "property: a Responses tool already emitted to %s on an item-less done marker rejects a different terminal snapshot",
  (target) => {
    for (const args of ["{}", '{"quoted":"exact"}']) {
      const call = { type: "function_call", call_id: "call_ready", name: "ready", arguments: args };
      const preceding = [
        { type: "response.output_item.added", output_index: 0, item: call },
        { type: "response.output_item.done", output_index: 0 },
      ];
      const control = new StreamTranslator("responses", target, "openai", "m");
      expect(convert(control, [...preceding, terminal([call])]).length).toBeGreaterThan(0);
      const translator = new StreamTranslator("responses", target, "openai", "m");
      consume(translator, preceding[0]!);
      const done = consume(translator, preceding[1]!);
      expect(Buffer.concat(done.chunks).toString("utf8")).toContain("call_ready");
      expect(() => consume(translator, terminal([{ ...call, arguments: args + " " }]))).toThrow(
        expect.objectContaining({ status: 502, code: "conversion_loss" }),
      );
    }
  },
);

test("symptom: responses -> chat streaming duplicates reasoning when both summary and raw reasoning deltas arrive", () => {
  const rawEvent = "response.reasoning_text.delta";
  const summaryEvent = "response.reasoning_summary_text.delta";
  for (const count of [1, 2, 5]) {
    for (const first of [rawEvent, summaryEvent]) {
      for (const thinkingDisplay of [undefined, "summarized"] as const) {
        const translator = new StreamTranslator("responses", "chat", "openai", "m1", {
          thinkingDisplay,
        });
        const chunks: Uint8Array[] = [];
        const send = (type: string, body: Record<string, unknown>) => {
          const data = JSON.stringify({ type, ...body });
          chunks.push(
            ...translator.consume({
              event: type,
              id: "",
              data,
              wire: `event: ${type}\ndata: ${data}\n\n`,
            }).chunks,
          );
        };
        const expected: string[] = [];
        const output = Array.from({ length: count }, (_, index) => {
          const raw = ` raw-${index}🧪`;
          const summary = ` summary-${index}界`;
          const order =
            index % 2 === 0
              ? [first, first === rawEvent ? summaryEvent : rawEvent]
              : [first === rawEvent ? summaryEvent : rawEvent, first];
          const snapshotOnly = index === count - 1 && count > 1;
          if (!snapshotOnly) {
            for (const event of order) {
              send(event, { output_index: index, delta: event === rawEvent ? raw : summary });
            }
          }
          expected.push(
            snapshotOnly || thinkingDisplay === "summarized" || order[0] === summaryEvent
              ? summary
              : raw,
          );
          return {
            type: "reasoning",
            summary: [{ type: "summary_text", text: summary }],
            content: [{ type: "reasoning_text", text: raw }],
          };
        });
        send("response.completed", {
          response: {
            id: "r1",
            status: "completed",
            output: [
              ...output,
              { type: "message", content: [{ type: "output_text", text: "Hi" }] },
            ],
            usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
          },
        });
        chunks.push(...translator.finalize());
        const events = new SSEParser().feed(Buffer.concat(chunks), true);
        const deltas = events
          .filter((event) => event.data !== "[DONE]")
          .map((event) => JSON.parse(event.data).choices?.[0]?.delta);
        expect(deltas.flatMap((delta) => delta?.reasoning_content ?? [])).toEqual(expected);
        expect(deltas.flatMap((delta) => delta?.content ?? []).join("")).toBe("Hi");
        expect(events.filter((event) => event.data === "[DONE]")).toHaveLength(1);
      }
    }
  }
});

test("symptom: Gemini tool streams reject a terminal total whose candidate count includes prior thoughts", () => {
  for (const cached of [0, 12, 1280]) {
    const prompt = cached + 92;
    const translator = new StreamTranslator("gemini", "chat", "gemini", "m", {
      includeChatUsage: true,
    });
    const events = convert(translator, [
      ...[1, 2].map((thoughts) => ({
        candidates: [{ content: { parts: [{ thought: true, text: "consider" }] } }],
        usageMetadata: {
          promptTokenCount: prompt,
          cachedContentTokenCount: cached,
          candidatesTokenCount: 0,
          thoughtsTokenCount: thoughts,
          totalTokenCount: prompt + thoughts,
        },
      })),
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: "read", args: { path: "index.txt" } } }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: prompt,
          cachedContentTokenCount: cached,
          candidatesTokenCount: 10,
          thoughtsTokenCount: 2,
          totalTokenCount: prompt + 10,
        },
      },
    ]);
    translator.assertComplete();
    translator.assertUsageTotal(translator.usage);
    expect(translator.usage).toMatchObject({
      input_tokens: "92",
      cached_input_tokens: String(cached),
      output_tokens: "10",
      reasoning_tokens: "2",
    });
    expect(events.some((event) => event.data.includes("index.txt"))).toBe(true);
    expect(events.at(-1)?.data).toBe("[DONE]");
  }
});
