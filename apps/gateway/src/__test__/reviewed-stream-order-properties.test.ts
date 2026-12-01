import { expect, test } from "bun:test";
import { invokeInference } from "./proxy-response-harness.ts";
import {
  chat,
  chatUsage,
  gemini,
  geminiFields,
  jsonFrames,
  messageEnd,
  options,
  policy,
  sourceFrames,
  start,
  textBlock,
  usage,
} from "./conversation-moderation-fixture.ts";

test("Gemini tool attachment and exact values survive review at all positions", async () => {
  const texts = ["aa", "bb", "cc"];
  for (const exact of ["9007199254740993", "-9007199254740993", "1.0000000000000000003"]) {
    for (let index = 0; index <= texts.length; index++) {
      const parts: Record<string, unknown>[] = texts.map((text) => ({ text }));
      parts.splice(index, 0, { functionCall: { name: "lookup", args: { record: 36 } } });
      const expected = [
        texts.slice(0, index).join("").toUpperCase(),
        "LOOKUP",
        texts.slice(index).join("").toUpperCase(),
      ].filter(Boolean);
      const result = await invokeInference(
        sourceFrames([gemini(parts, "STOP")]).replace('"record":36', '"record":' + exact),
        {
          ...options,
          ...policy,
          operation: "gemini",
          fields: geminiFields,
          transformStreamContent: (value) => value.toUpperCase(),
        },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([usage]);
      expect(result.wire).toContain('"record":' + exact);
      const assembled = jsonFrames(result.wire)
        .flatMap((frame) => frame.candidates[0].content?.parts ?? [])
        .map((part) => (part.functionCall?.name === "lookup" ? "LOOKUP" : (part.text ?? "")))
        .join("");
      expect(assembled).toBe(expected.join(""));
    }
  }
});

test("Messages block identity survives review across the historical block-count threshold", async () => {
  for (const count of [1, 63, 64, 65, 127]) {
    for (const fast of [true, false]) {
      const texts = Array.from({ length: count }, (_, index) => "v" + index + "界");
      const body = sourceFrames([
        start,
        ...texts.flatMap((text, index) => textBlock(index, text)),
        ...messageEnd,
      ]);
      const result = await invokeInference(body, {
        ...options,
        ...policy,
        operation: "messages",
        fast,
        transformStreamContent: (text) => text,
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      const found = new Map<number, string>();
      for (const frame of jsonFrames(result.wire)) {
        if (frame.delta?.type === "text_delta")
          found.set(frame.index, (found.get(frame.index) ?? "") + frame.delta.text);
      }
      expect([...found.entries()]).toEqual(texts.map((value, index) => [index, value]));
    }
  }
});

test("transparent Gemini placeholders preserve the single end review and text", async () => {
  const texts = ["first", "mid", "late"];
  for (const blanks of [0, 1, 4]) {
    for (let at = 0; at <= texts.length; at++) {
      const pieces = [...texts];
      pieces.splice(at, 0, ...Array.from({ length: blanks }, () => ""));
      const calls: string[] = [];
      const wire = sourceFrames(
        pieces.map((text, index) =>
          gemini([{ text }], index === pieces.length - 1 ? "STOP" : undefined),
        ),
      );
      const result = await invokeInference(wire, {
        ...options,
        ...policy,
        operation: "gemini",
        fields: geminiFields,
        transformStreamContent: (text) => {
          calls.push(text);
          return text.toUpperCase();
        },
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(calls).toEqual([texts.join("")]);
      expect(
        jsonFrames(result.wire)
          .flatMap((frame) => frame.candidates[0].content?.parts ?? [])
          .map((part) => part.text ?? "")
          .join(""),
      ).toBe(texts.join("").toUpperCase());
    }
  }
});

test("absence and explicit null legacy calls preserve the complete Chat text review", async () => {
  for (const count of [1, 127, 128, 129]) {
    for (const placement of ["absent", "first", "alternate", "all"]) {
      const text = Array.from({ length: count }, (_, i) => String(i % 10));
      const calls: string[] = [];
      const frames = text.map((content, i) =>
        chat({
          content,
          ...(placement === "all" ||
          (placement === "alternate" && i % 2 === 0) ||
          (placement === "first" && i === 0)
            ? { function_call: null }
            : {}),
        }),
      );
      const result = await invokeInference(
        sourceFrames([...frames, { ...chat({}, "stop"), usage: chatUsage }], true),
        {
          ...options,
          ...policy,
          streamPolicyWindowBytes: 512,
          transformStreamContent: (value) => {
            calls.push(value);
            return value;
          },
        },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(calls).toEqual([text.join("")]);
      expect(
        jsonFrames(result.wire)
          .map((frame) => frame.choices[0]?.delta.content ?? "")
          .join(""),
      ).toBe(text.join(""));
    }
  }
});

test("Chat role precedes all approved content across the window boundary", async () => {
  for (const length of [1, 127, 128, 129, 200, 384]) {
    for (const fast of [false, true]) {
      const text = "x".repeat(length);
      const body = sourceFrames(
        [chat({ role: "assistant", content: text }), { ...chat({}, "stop"), usage: chatUsage }],
        true,
      );
      const result = await invokeInference(body, {
        ...options,
        fast,
        outputPolicy: "on_stream_chunk",
        transformStreamContent: (value) => value,
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      const deltas = jsonFrames(result.wire).flatMap((frame) =>
        frame.choices.map((choice: { delta: unknown }) => choice.delta),
      );
      expect(deltas[0]).toEqual({ role: "assistant" });
      expect(deltas.map((delta) => delta.content ?? "").join("")).toBe(text);
    }
  }
});

test.each(["on_stream_end", "on_stream_chunk"] as const)(
  "Chat %s preserves the relative order of approved content, refusals and tool calls",
  async (outputPolicy) => {
    const tool = (index: number, name: string) =>
      chat({
        tool_calls: [
          { index, id: "call_" + name, type: "function", function: { name, arguments: "{}" } },
        ],
      });
    const events = {
      A: chat({ content: "a" }),
      B: chat({ content: "b" }),
      "refusal:R": chat({ refusal: "r" }),
      "tool:search": tool(0, "search"),
      "tool:lookup": tool(1, "lookup"),
    };
    for (const order of [
      ["tool:search", "A", "refusal:R", "B", "tool:lookup"],
      ["A", "refusal:R", "tool:search", "tool:lookup", "B"],
      ["refusal:R", "A", "B", "tool:search", "tool:lookup"],
      ["A", "tool:search", "B", "refusal:R", "tool:lookup"],
      ["A", "tool:search", "tool:lookup", "B", "refusal:R"],
    ] as const) {
      const frames = [
        chat({ role: "assistant" }),
        ...order.map((key) => events[key]),
        { ...chat({}, "tool_calls"), usage: chatUsage },
      ];
      for (const fast of [false, true]) {
        const result = await invokeInference(sourceFrames(frames, true), {
          ...options,
          fast,
          outputPolicy,
          streamPolicyWindowBytes: outputPolicy === "on_stream_end" ? 32 : 1,
          transformStreamContent: (text) => text.toUpperCase(),
        });
        expect(result.finalized, JSON.stringify(order)).toEqual(["SETTLED"]);
        const delivered: string[] = [];
        for (const frame of jsonFrames(result.wire)) {
          const delta = frame.choices[0].delta;
          if (typeof delta.content === "string") delivered.push(...delta.content);
          if (typeof delta.refusal === "string") {
            for (const char of delta.refusal) delivered.push("refusal:" + char);
          }
          for (const call of delta.tool_calls ?? []) delivered.push("tool:" + call.function.name);
        }
        expect(delivered).toEqual([...order]);
      }
    }
  },
);

test.each(["unreviewed", "on_stream_end", "on_stream_chunk"] as const)(
  "Chat %s keeps token probabilities only when delivering the original scored text",
  async (review) => {
    const words = ["east", "north", "west"];
    for (const scoredPosition of [0, 1, 2]) {
      const score = { content: [{ token: words[scoredPosition]!, logprob: -0.5 }] };
      const events = words.map((word, i) => {
        const frame = chat({ content: word }, i === words.length - 1 ? "stop" : null);
        return {
          ...frame,
          choices:
            i === scoredPosition ? [{ ...frame.choices[0]!, logprobs: score }] : frame.choices,
          ...(i === words.length - 1 ? { usage: chatUsage } : {}),
        };
      });
      const result = await invokeInference(sourceFrames(events, true), {
        ...options,
        ...(review === "unreviewed"
          ? {}
          : {
              outputPolicy: review,
              streamPolicyWindowBytes: review === "on_stream_end" ? 32 : 4,
              transformStreamContent: (text: string) => text.toUpperCase(),
            }),
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      const choices = jsonFrames(result.wire).flatMap((frame) => frame.choices);
      expect(choices.map((choice) => choice.delta.content ?? "").join("")).toBe(
        review === "unreviewed" ? "eastnorthwest" : "EASTNORTHWEST",
      );
      expect(
        choices.flatMap((choice) => (choice.logprobs === undefined ? [] : [choice.logprobs])),
      ).toEqual(review === "unreviewed" ? [score] : []);
    }
  },
);

test.each([4, 11])(
  "Messages releases the approved prefix at the %i-byte review window and gates the remaining tail on settlement",
  async (window) => {
    for (const [firstSize, secondSize] of [
      [1, window - 2],
      [1, window - 1],
      [1, window],
      [window - 1, 2],
      [window, window],
      [window + 1, window + 2],
    ] as const) {
      const body = sourceFrames([
        start,
        ...textBlock(0, "a".repeat(firstSize)),
        ...textBlock(1, "b".repeat(secondSize)),
        ...messageEnd,
      ]);
      for (const failSettlement of [false, true]) {
        const result = await invokeInference(body, {
          ...options,
          operation: "messages",
          outputPolicy: "on_stream_chunk",
          streamPolicyWindowBytes: window,
          transformStreamContent: (text) => text.toUpperCase(),
          failSettlement,
        });
        const frames = jsonFrames(result.wire);
        const actual: string[] = [];
        for (const frame of frames) {
          if (frame.delta?.type !== "text_delta") continue;
          for (const char of frame.delta.text) actual.push(frame.index + ":" + char);
        }
        const approved = [
          ...Array<string>(firstSize).fill("0:A"),
          ...Array<string>(secondSize).fill("1:B"),
        ];
        const visible = failSettlement ? Math.max(0, approved.length - window) : approved.length;
        expect(actual, `first=${firstSize} second=${secondSize} failed=${failSettlement}`).toEqual(
          approved.slice(0, visible),
        );
        expect(frames.some((frame) => frame.type === "message_stop")).toBe(!failSettlement);
        expect(result.finalized).toEqual([failSettlement ? "UNKNOWN" : "SETTLED"]);
        if (failSettlement) expect(result.wire).toContain("ledger_commit_failed");
      }
    }
  },
);
