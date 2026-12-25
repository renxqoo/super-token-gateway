import { expect, test } from "bun:test";
import { encodeSSE, SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";
import { TokenizerOutputCapture } from "../plaintext.ts";
import { extractUsage } from "../../index.ts";

function frame(translator: StreamTranslator, body: Record<string, unknown>) {
  return translator.consume({ event: "message", id: "", wire: "", data: JSON.stringify(body) });
}

test.each(["chat", "gemini"] as const)(
  "symptom: streamed Gemini tool snapshots bypass the retained bytes budget for %s clients",
  (target) => {
    const translator = new StreamTranslator("gemini", target, "gemini", "m", { maxAggregate: 64 });
    const tool = (id: string) => ({
      candidates: [
        {
          content: {
            parts: [{ functionCall: { id, name: "lookup", args: { key: "雪".repeat(9) } } }],
          },
        },
      ],
    });
    for (let repeated = 0; repeated < 3; repeated++) frame(translator, tool("first"));
    expect(() => frame(translator, tool("second"))).toThrow(
      expect.objectContaining({ status: 502, code: "conversion_limit" }),
    );
  },
);

test("mutating any byte of one Chat completion frame preserves the next encoded completion", () => {
  const expected = "data: [DONE]\n\n";
  for (let offset = 0; offset < expected.length; offset++) {
    const translator = new StreamTranslator("chat", "chat", "openai", "m");
    frame(translator, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    const [done] = translator.consume({
      event: "message",
      id: "",
      wire: "",
      data: "[DONE]",
    }).chunks;
    expect(new TextDecoder().decode(done)).toBe(expected);
    const saved = done![offset]!;
    try {
      done![offset] = saved ^ 1;
      expect(new TextDecoder().decode(encodeSSE("[DONE]"))).toBe(expected);
    } finally {
      done![offset] = saved;
    }
  }
});

test("visible text after stop or length is rejected as trailing content and fails the stream", () => {
  for (const finish of ["stop", "length"]) {
    for (const batches of [["x"], ["early", "雪", "🙂"]]) {
      const translator = new StreamTranslator("chat", "chat", "openai", "m");
      const capture = new TokenizerOutputCapture("chat");
      translator.observedOutput.capture = capture;
      for (const content of batches)
        frame(translator, { choices: [{ index: 0, delta: { content } }] });
      frame(translator, { choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      expect(capture.chatFinishReasons()).toEqual([{ index: 0, reason: finish }]);
      expect(() =>
        frame(translator, { choices: [{ index: 0, delta: { content: "late" } }] }),
      ).toThrow(expect.objectContaining({ status: 502, code: "unexpected_trailing_event" }));
      expect(translator.failed).toBe(true);
    }
  }
});

test("a Responses tool completion releases precisely the contiguous ready Gemini output prefix", () => {
  const endings = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  for (const order of endings) {
    const translator = new StreamTranslator("responses", "gemini", "openai", "m");
    const observed: string[] = [];
    const see = (body: Record<string, unknown>) => {
      for (const event of new SSEParser().feed(
        Buffer.concat(frame(translator, body).chunks),
        true,
      )) {
        const payload = JSON.parse(event.data) as {
          candidates: {
            content: { parts: { text?: string; functionCall?: { name: string } }[] };
          }[];
        };
        for (const part of payload.candidates[0]!.content.parts)
          observed.push(part.text ?? part.functionCall!.name);
      }
    };
    for (let i = 0; i < 3; i++) {
      see({
        type: "response.output_item.added",
        output_index: i * 2,
        item: { type: "function_call", call_id: "id" + i, name: "tool" + i },
      });
      see({ type: "response.output_text.delta", output_index: i * 2 + 1, delta: "text" + i });
    }
    expect(observed).toEqual([]);
    const done = new Set<number>();
    for (const i of order) {
      done.add(i);
      see({
        type: "response.output_item.done",
        output_index: i * 2,
        item: { type: "function_call", call_id: "id" + i, name: "tool" + i, arguments: "{}" },
      });
      const expected: string[] = [];
      for (let j = 0; j < 3 && done.has(j); j++) expected.push("tool" + j, "text" + j);
      expect(observed, JSON.stringify(order)).toEqual(expected);
    }
  }
});

test("nested provider cache counters partition input by their declared path", () => {
  for (const path of [["hit"], ["details", "hit"], ["custom", "v2", "cache", "hit"]]) {
    for (const [total, hit] of [
      [11n, 0n],
      [11n, 11n],
      [31n, 13n],
      [9007199254741009n, 9007199254740993n],
    ] as const) {
      let nested: unknown = hit.toString();
      for (const segment of path.toReversed()) nested = { [segment]: nested };
      const body = {
        usage: {
          prompt_tokens: total.toString(),
          completion_tokens: 3,
          ...(nested as Record<string, unknown>),
        },
      };
      const read = (hit_field: string) =>
        extractUsage(body, "openai", undefined, { hit_field, miss_field: "missing.counter" });
      const expected = {
        input_tokens: (total - hit).toString(),
        cached_input_tokens: hit.toString(),
        output_tokens: "3",
      };
      expect(read(path.join("."))).toEqual(expected);
      expect(read("unrelated." + path.join("."))).toEqual({
        input_tokens: total.toString(),
        output_tokens: "3",
      });
    }
  }
});

test("symptom: a fragmented tool name bypasses its aggregate UTF-8 budget", () => {
  for (const name of ["list", "é文a", "雪山", "🌿雪x"]) {
    const letters = [...name];
    for (let cuts = 0; cuts < 2 ** (letters.length - 1); cuts++) {
      const fragments = [letters[0]!];
      for (let i = 1; i < letters.length; i++) {
        if (cuts & (1 << (i - 1))) fragments.push(letters[i]!);
        else fragments[fragments.length - 1] += letters[i]!;
      }
      for (const spare of [-1, 0, 1]) {
        const translator = new StreamTranslator("chat", "responses", "openai", "m", {
          maxAggregate: Buffer.byteLength(name) + spare,
        });
        const feed = (data: string) =>
          translator.consume({ event: "message", id: "", wire: "", data }).chunks;
        const frames = fragments.map((part) => ({
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: part } }] } }],
        }));
        const fragmentsOutput = () => frames.flatMap((body) => feed(JSON.stringify(body)));
        const detail = `name=${name} cuts=${cuts} spare=${spare}`;
        if (spare < 0) {
          expect(fragmentsOutput, detail).toThrow("Converted response aggregate exceeds limit");
          continue;
        }
        const output = [
          ...fragmentsOutput(),
          ...feed(
            JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
          ),
          ...feed("[DONE]"),
          ...translator.finalize(),
        ];
        const events = new SSEParser().feed(Buffer.concat(output), true);
        const completed = events.find(({ event }) => event === "response.completed")!;
        expect(JSON.parse(completed.data).response.output, detail).toMatchObject([
          { type: "function_call", name },
        ]);
      }
    }
  }
});
