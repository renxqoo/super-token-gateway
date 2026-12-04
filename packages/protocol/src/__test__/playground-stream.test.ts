import { expect, test } from "bun:test";
import { encodeSSE } from "../sse.ts";
import { readPlaygroundStream } from "../playground-stream.ts";

test.each([
  ["chat", "[DONE]"],
  ["responses", { type: "response.completed" }],
  ["messages", { type: "message_stop" }],
  ["gemini", { candidates: [{ finishReason: "STOP" }] }],
] as const)(
  "symptom: %s Playground treats clean EOF as success without the protocol terminal",
  async (protocol, terminal) => {
    const partial = { choices: [{ delta: { content: "部分答案" } }] };
    for (const sequence of [
      encodeSSE(partial),
      Buffer.concat([encodeSSE(partial), encodeSSE(terminal)]),
    ]) {
      const complete = sequence.byteLength > encodeSSE(partial).byteLength;
      for (let cut = 0; cut <= sequence.byteLength; cut++) {
        const seen: unknown[] = [];
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(sequence.subarray(0, cut));
            controller.enqueue(sequence.subarray(cut));
            controller.close();
          },
        });
        const result = readPlaygroundStream(body, protocol, (frame) => seen.push(frame));
        if (complete) await result;
        else await expect(result).rejects.toThrow("推理流在完成前断开");
        expect(seen[0]).toEqual(partial);
        expect(body.locked).toBe(false);
      }
    }
  },
);

test("symptom: Playground loses valid SSE text before malformed UTF-8 from the same read", async () => {
  const first = { choices: [{ delta: { content: "序😀�" } }] };
  const firstEvent = encodeSSE(first);
  const bytes = Buffer.concat([
    Uint8Array.of(0xef, 0xbb, 0xbf),
    firstEvent,
    Uint8Array.of(0x64, 0x61, 0x74, 0x61, 0x3a, 0x20, 0xe0, 0x80, 0x80, 10, 10),
    encodeSSE({ choices: [{ delta: { content: "不应交付" } }] }),
  ]);
  for (let cut = 0; cut <= bytes.length; cut++) {
    const seen: unknown[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, cut));
        controller.enqueue(bytes.subarray(cut));
        controller.close();
      },
    });
    await expect(readPlaygroundStream(body, "chat", (frame) => seen.push(frame))).rejects.toThrow(
      "Invalid UTF-8 in upstream SSE",
    );
    expect(seen, `cut=${cut}`).toEqual([first]);
    expect(body.locked).toBe(false);
  }
});
