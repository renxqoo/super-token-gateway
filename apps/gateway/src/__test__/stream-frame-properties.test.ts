import { expect, test } from "bun:test";
import { SSEParser } from "@gateway/protocol";
import { invokeInference } from "./proxy-response-harness.ts";

const encoder = new TextEncoder();

test.each([255, 256, 257, 513])(
  "property: Chat Gateway relays all %i SSE deltas in order across transport partitions and settles once",
  async (count) => {
    const expected = Array.from({ length: count }, (_, index) => `序${index};`);
    const records = [
      ...expected.map((content) => ({ choices: [{ index: 0, delta: { content } }] })),
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 17, completion_tokens: 23 } },
    ];
    const frames = records.map((record) => `data: ${JSON.stringify(record)}\n\n`);
    const body = frames.join("") + "data: [DONE]\n\n";
    const bytes = encoder.encode(body);
    const lastBurstByte = encoder.encode(frames.slice(0, 256).join("")).length;
    const unicodeByte = bytes.indexOf(0xe5) + 1;
    const partitions = [
      [bytes],
      [bytes.subarray(0, lastBurstByte), bytes.subarray(lastBurstByte)],
      [
        bytes.subarray(0, unicodeByte),
        bytes.subarray(unicodeByte, lastBurstByte - 3),
        bytes.subarray(lastBurstByte - 3),
      ],
    ];
    for (const chunks of partitions) {
      const result = await invokeInference(body, { stream: true, streamChunks: chunks });
      expect(result.status).toBe(200);
      const sse = new SSEParser().feed(encoder.encode(result.wire), true);
      const text = sse.flatMap(({ data }) => {
        if (data === "[DONE]") return [];
        const frame = JSON.parse(data) as { choices?: { delta?: { content?: string } }[] };
        return frame.choices?.flatMap(({ delta }) => (delta?.content ? [delta.content] : [])) ?? [];
      });
      expect(text).toEqual(expected);
      expect(sse.filter(({ data }) => data === "[DONE]")).toHaveLength(1);
      expect(sse.at(-1)?.data).toBe("[DONE]");
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([{ input_tokens: "17", output_tokens: "23" }]);
    }
  },
);

test.each([
  { name: "invalid UTF-8", broken: Uint8Array.of(0xff, 10, 10) },
  { name: "oversized frame", broken: encoder.encode("data: " + "x".repeat(1_048_576) + "\n\n") },
])(
  "symptom: $name drops prior Chat SSE frames when they share the same transport chunk",
  async ({ broken }) => {
    const prefix = encoder.encode(
      'data: {"choices":[{"index":0,"delta":{"content":"稳😀�"}}]}\r\r',
    );
    const bytes = Buffer.concat([prefix, broken]);
    for (const cut of [
      0,
      prefix.indexOf(0xf0) + 2,
      prefix.length - 1,
      prefix.length,
      bytes.length,
    ]) {
      const result = await invokeInference("", {
        stream: true,
        streamChunks: [bytes.subarray(0, cut), bytes.subarray(cut)].filter((chunk) => chunk.length),
        configOverrides: { streamEstimatedSettlement: false },
      });
      const events = new SSEParser().feed(encoder.encode(result.wire), true);
      expect(
        events.map(({ data }) => JSON.parse(data)),
        `cut=${cut}`,
      ).toMatchObject([
        { choices: [{ delta: { content: "稳😀�" } }] },
        { error: { code: "invalid_upstream" } },
      ]);
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
    }
  },
);
