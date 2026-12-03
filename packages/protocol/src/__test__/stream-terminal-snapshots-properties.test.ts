import { expect, test } from "bun:test";
import { SSEParser, StreamTranslator } from "../index.ts";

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
    const translator = new StreamTranslator("responses", target, "openai", "m");
    consume(translator, {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      delta: "already delivered",
    });
    expect(() =>
      consume(
        translator,
        terminal([{ type: "message", content: [{ type: "output_text", text: "" }] }]),
      ),
    ).toThrow(expect.objectContaining({ status: 502, code: "conversion_loss" }));
  },
);

test.each(targets)(
  "symptom: an empty Responses terminal reasoning snapshot silently erased streamed reasoning in %s",
  (target) => {
    const translator = new StreamTranslator("responses", target, "openai", "m");
    consume(translator, {
      type: "response.reasoning_summary_text.delta",
      output_index: 0,
      delta: "planning",
    });
    expect(() => consume(translator, terminal([{ type: "reasoning", summary: [] }]))).toThrow(
      expect.objectContaining({ status: 502, code: "conversion_loss" }),
    );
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
