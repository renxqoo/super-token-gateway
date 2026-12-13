import { expect, test } from "bun:test";
import type { ProxyDependencies } from "../inference/types.ts";
import { chat, chatStream, sourceFrames, usage } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

type Kind = "meta" | "text" | "final";
type Frame = { kind: Kind; wire: string };

const encoder = new TextEncoder();

test.each([false, true])(
  "cancelled WASM streams settle only the complete plugin report (reader=%s)",
  async (cancelResponseReader) => {
    for (const finished of [false, true]) {
      const streamChunks = [encoder.encode('data: {"text":"answer"}\n\n')];
      if (finished) streamChunks.push(encoder.encode('data: {"finish":true}\n\n'));
      const result = await invokeInference("", {
        stream: true,
        streamChunks,
        cancelAfterChunks: streamChunks.length,
        cancelResponseReader,
        configOverrides: { streamEstimatedSettlement: false },
        wasmStreamEvent: (raw) =>
          JSON.parse(raw).finish
            ? { done: true, usage, chunks: [chat({}, "stop")] }
            : { chunks: [chat({ content: "answer" })] },
      });
      expect(result.drained).toBe(true);
      expect(result.upstreamCancelled).toBe(true);
      expect(result.finalized, result.wire).toEqual([finished ? "SETTLED" : "UNKNOWN"]);
      expect(result.settledUsages).toEqual(finished ? [usage] : []);
    }
  },
);

test.each([false, true])(
  "cancellation while an image result awaits its terminal event frees the stream once (reader=%s)",
  async (cancelResponseReader) => {
    for (const hasImage of [false, true]) {
      const streamChunks = [encoder.encode('event: progress\ndata: {"step":1}\n\n')];
      if (hasImage)
        streamChunks.push(encoder.encode('event: image_ready\ndata: {"b64_json":"QUJD"}\n\n'));
      const result = await invokeInference("", {
        operation: "images",
        fields: { prompt: "sample", stream: true, n: 1 },
        stream: true,
        streamChunks,
        cancelAfterChunks: streamChunks.length,
        cancelResponseReader,
        overrides: {
          media_stream_image: { event: "image_ready" },
          media_stream_terminal: { event: "render_finished" },
        },
      });
      expect(result.drained).toBe(true);
      expect(result.upstreamCancelled).toBe(true);
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
      expect(result.wire).not.toContain("QUJD");
    }
  },
);
const words = ["alpha ", "beta ", "gamma ", "delta "];

const data = (kind: Kind, body: unknown): Frame => ({
  kind,
  wire: `data: ${typeof body === "string" ? body : JSON.stringify(body)}\n\n`,
});
const named = (kind: Kind, body: { type: string } & Record<string, unknown>): Frame => ({
  kind,
  wire: `event: ${body.type}\n${data(kind, body).wire}`,
});

const protocols = [
  {
    name: "chat",
    operation: "chat" as const,
    sampled: false,
    final: { input_tokens: "17", output_tokens: "23" },
    earlyInput: undefined,
    frames: [
      data("meta", { choices: [{ index: 0, delta: { role: "assistant" } }] }),
      ...words.map((content) => data("text", { choices: [{ index: 0, delta: { content } }] })),
      data("meta", { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      data("final", { choices: [], usage: { prompt_tokens: 17, completion_tokens: 23 } }),
      data("meta", "[DONE]"),
    ],
  },
  {
    name: "messages",
    operation: "messages" as const,
    sampled: false,
    final: { input_tokens: "17", output_tokens: "23" },
    earlyInput: "17",
    frames: [
      named("meta", {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "test-chat",
          content: [],
          usage: { input_tokens: 17, output_tokens: 1 },
        },
      }),
      named("meta", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      }),
      ...words.map((text) =>
        named("text", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        }),
      ),
      named("meta", { type: "content_block_stop", index: 0 }),
      named("final", {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 23 },
      }),
      named("meta", { type: "message_stop" }),
    ],
  },
  {
    name: "gemini",
    operation: "gemini" as const,
    sampled: false,
    final: { input_tokens: "17", output_tokens: "23" },
    earlyInput: undefined,
    frames: [
      ...words.map((text) =>
        data("text", { candidates: [{ content: { role: "model", parts: [{ text }] } }] }),
      ),
      data("final", {
        candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 23 },
      }),
    ],
  },
  {
    name: "responses",
    operation: "responses" as const,
    sampled: false,
    final: { input_tokens: "17", output_tokens: "23" },
    earlyInput: undefined,
    frames: [
      named("meta", {
        type: "response.created",
        response: { id: "resp_1", status: "in_progress", output: [] },
      }),
      named("meta", {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "msg_1", type: "message", role: "assistant", content: [] },
      }),
      named("meta", {
        type: "response.content_part.added",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "" },
      }),
      ...words.map((delta) =>
        named("text", {
          type: "response.output_text.delta",
          item_id: "msg_1",
          output_index: 0,
          content_index: 0,
          delta,
        }),
      ),
      named("final", {
        type: "response.completed",
        response: {
          id: "resp_1",
          status: "completed",
          output: [
            {
              id: "msg_1",
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: words.join("") }],
            },
          ],
          usage: { input_tokens: 17, output_tokens: 23 },
        },
      }),
    ],
  },
  {
    name: "chat with usage on the finish chunk",
    operation: "chat" as const,
    sampled: true,
    final: { input_tokens: "17", output_tokens: "23" },
    earlyInput: undefined,
    frames: [
      ...words.map((content) => data("text", { choices: [{ index: 0, delta: { content } }] })),
      data("meta", {
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 17, completion_tokens: 23 },
      }),
      data("final", "[DONE]"),
    ],
  },
  {
    name: "gemini with running usage",
    operation: "gemini" as const,
    sampled: true,
    final: { input_tokens: "17", output_tokens: "23" },
    earlyInput: "17",
    frames: [
      data("meta", { usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 1 } }),
      ...words.map((text, index) =>
        data("text", {
          candidates: [{ content: { role: "model", parts: [{ text }] } }],
          usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 2 + index },
        }),
      ),
      data("final", {
        candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 23 },
      }),
    ],
  },
  {
    name: "chat with no output",
    operation: "chat" as const,
    sampled: false,
    final: { input_tokens: "17", output_tokens: "0" },
    earlyInput: undefined,
    frames: [
      data("meta", { choices: [{ index: 0, delta: { role: "assistant" } }] }),
      data("meta", { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      data("final", { choices: [], usage: { prompt_tokens: 17, completion_tokens: 0 } }),
      data("meta", "[DONE]"),
    ],
  },
];

test.each(
  protocols.flatMap((item) =>
    [true, false].flatMap((estimates) =>
      [false, true].map((cancelResponseReader) => ({ ...item, estimates, cancelResponseReader })),
    ),
  ),
)(
  "property: a $name disconnect anywhere in any frame ends the hold once with the received evidence (estimates=$estimates, reader=$cancelResponseReader)",
  async ({
    name,
    operation,
    frames,
    earlyInput,
    sampled,
    final,
    estimates,
    cancelResponseReader,
  }) => {
    let previousOutput = 0n;
    const outcomes = { unknown: 0, partial: 0, exact: 0 };
    for (let complete = 0; complete <= frames.length; complete++) {
      const received = frames.slice(0, complete);
      const next = frames[complete] && encoder.encode(frames[complete]!.wire);
      const partials = next ? [0, 1, Math.floor(next.length / 2), next.length - 1] : [0];
      for (const partial of partials) {
        const chunks = received.map(({ wire }) => encoder.encode(wire));
        if (next && partial > 0) chunks.push(next.subarray(0, partial));
        const result = await invokeInference("", {
          operation,
          stream: true,
          streamChunks: chunks,
          cancelAfterChunks: chunks.length,
          cancelResponseReader,
          configOverrides: { streamEstimatedSettlement: estimates },
          ...(operation === "gemini"
            ? { fields: { contents: [{ role: "user", parts: [{ text: "Hi" }] }] } }
            : operation === "responses"
              ? { fields: { input: "Hi" } }
              : operation === "messages"
                ? { fields: { max_tokens: 100 } }
                : {}),
        });
        const label = `${name} after ${complete} frames and ${partial} bytes`;
        expect(result.holds, label).toBe(1);
        expect(result.drained, label).toBe(true);
        expect(result.upstreamCancelled, label).toBe(true);

        const hasText = received.some(({ kind }) => kind === "text");
        if (hasText && received.some(({ kind }) => kind === "final")) {
          outcomes.exact++;
          expect(result.finalized, label).toEqual(["SETTLED"]);
          expect(result.settledUsages, label).toEqual([final]);
          expect(result.estimatedStreamSettlements, label).toBe(0);
        } else if (hasText && estimates) {
          outcomes.partial++;
          expect(result.finalized, label).toEqual(["SETTLED"]);
          if (!sampled) expect(result.estimatedStreamSettlements, label).toBe(1);
          const usage = result.settledUsages[0]!;
          const output = BigInt(usage.output_tokens!);
          expect(output > 0n && output >= previousOutput, `${label}: output ${output}`).toBe(true);
          previousOutput = output;
          if (earlyInput) expect(usage.input_tokens, label).toBe(earlyInput);
          expect(BigInt(usage.input_tokens!) + output <= 1000n, label).toBe(true);
        } else {
          outcomes.unknown++;
          expect(result.finalized, label).toEqual(["UNKNOWN"]);
          expect(result.settledUsages, label).toEqual([]);
        }
      }
    }
    expect(outcomes.unknown).toBeGreaterThan(0);
    expect(outcomes.partial > 0).toBe(estimates && frames.some(({ kind }) => kind === "text"));
    expect(outcomes.exact > 0).toBe(frames.some(({ kind }) => kind === "text"));
  },
);

test("symptom: cancelling a keep-alive reader during buffered settlement loses delivery review", async () => {
  const records: Parameters<NonNullable<ProxyDependencies["recordInferenceRequest"]>>[0][] = [];
  const result = await invokeInference(chatStream({ content: "answer" }), {
    stream: true,
    fast: true,
    cancelBridgeAt: "settlement",
    configOverrides: { defaultFirstContentTimeoutMs: 200 },
    recordRequest: (record) => records.push(record),
  });
  expect(result.wire).toContain(": keep-alive");
  expect(result.wire).not.toContain("answer");
  expect(result.drained).toBe(true);
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.deliveryReviews).toEqual([{ reason: "UNCONFIRMED" }]);
  expect(records).toMatchObject([{ error_code: "client_aborted" }]);
});

test.each(["queued", "forwarded"] as const)(
  "symptom: the keep-alive bridge charges internal buffers as delivery (%s)",
  async (cancelBridgeAt) => {
    const chunks = [{ role: "assistant" }, { content: "answer" }].map((delta) =>
      new TextEncoder().encode(
        sourceFrames([{ choices: [{ index: 0, delta, finish_reason: null }] }]),
      ),
    );
    const result = await invokeInference("", {
      stream: true,
      streamChunks: chunks,
      cancelAfterChunks: chunks.length,
      cancelBridgeAt,
      configOverrides: { defaultFirstContentTimeoutMs: 500, streamEstimatedSettlement: true },
    });
    expect(result.drained).toBe(true);
    expect(result.wire).toContain(": keep-alive");
    if (cancelBridgeAt === "queued") {
      expect(result.wire).not.toContain("answer");
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
      expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
    } else {
      expect(result.wire).toContain("answer");
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.deliveryReviews).toEqual([]);
    }
  },
);

test.each([
  { cancelBridgeAt: "committed", fast: false },
  { cancelBridgeAt: "delivered", fast: false },
  { cancelBridgeAt: "committed", fast: true },
  { cancelBridgeAt: "delivered", fast: true },
] as const)(
  "symptom: cancelling the bridge after the inner stream finishes misses an unconfirmed debit ($cancelBridgeAt, fast=$fast)",
  async ({ cancelBridgeAt, fast }) => {
    const frames = [
      sourceFrames([chat({ role: "assistant" })]),
      sourceFrames([chat({ content: "answer" })]),
      sourceFrames(
        [{ ...chat({}, "stop"), usage: { prompt_tokens: 11, completion_tokens: 8 } }],
        true,
      ),
    ];
    const result = await invokeInference(fast ? frames.join("") : "", {
      stream: true,
      fast,
      ...(fast ? {} : { streamChunks: frames.map((frame) => encoder.encode(frame)) }),
      cancelBridgeAt,
      configOverrides: { defaultFirstContentTimeoutMs: 500 },
    });
    expect(result.drained).toBe(true);
    expect(result.wire).toContain(": keep-alive");
    expect(result.wire.includes("answer")).toBe(cancelBridgeAt === "delivered");
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.deliveryReviews).toEqual(
      cancelBridgeAt === "committed" ? [{ reason: "UNCONFIRMED" }] : [],
    );
  },
);
