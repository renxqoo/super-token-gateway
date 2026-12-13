import { expect, test } from "bun:test";
import type { Usage } from "@gateway/ai/values";
import { encodeSSE, SSEParser } from "@gateway/ai";
import type { RelayedStreamAttempt } from "../inference/attempt/response/stream-attempt.ts";
import { relayConversationStream } from "../inference/attempt/response/conversation-stream.ts";
import {
  createStreamChunkReader,
  createStreamRelay,
  peekStream,
} from "../inference/attempt/stream-relay.ts";

function carriesMessagesText(chunk: Uint8Array): boolean {
  return new SSEParser()
    .feed(chunk, true)
    .some(
      ({ event, data }) => event === "content_block_delta" && Boolean(JSON.parse(data).delta?.text),
    );
}

test("symptom: cancellation during asynchronous prelude inspection returns a completed frame", async () => {
  for (const matchAtEnd of [false, true]) {
    for (const cancel of [false, true]) {
      const abort = new AbortController();
      const reason = new Error("aborted during prelude inspection");
      const bytes = Uint8Array.of(71);
      const source = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
      const result = peekStream(
        source,
        async (_chunk, final) => {
          if (final !== matchAtEnd) return undefined;
          await Promise.resolve();
          if (cancel) abort.abort(reason);
          return "complete";
        },
        abort.signal,
      );
      if (cancel) {
        await expect(result).rejects.toBe(reason);
      } else {
        const { body, found } = await result;
        expect(found).toBe("complete");
        expect(new Uint8Array(await new Response(body).arrayBuffer())).toEqual(bytes);
      }
      expect(source.locked).toBe(false);
    }
  }
});

test.each([true, false])(
  "an aborted SSE reports whether its error frame fits (backpressure=%s)",
  async (backpressure) => {
    const abort = new AbortController();
    const enqueued = Promise.withResolvers<void>();
    const allowFinish = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const failure = new Error("upstream timeout");
    const marker = new Uint8Array([255]);
    const capacity: boolean[] = [];
    const body = createStreamRelay(
      async (writer) => {
        await writer.enqueue(new Uint8Array(backpressure ? 64 * 1024 : 1));
        enqueued.resolve();
        await allowFinish.promise;
      },
      {
        signal: abort.signal,
        cancel() {},
        async fail() {},
        abortedFrame(canEnqueue) {
          capacity.push(canEnqueue);
          return marker;
        },
        finish: finished.resolve,
      },
    );
    await enqueued.promise;
    abort.abort(failure);
    allowFinish.resolve();
    await finished.promise;
    const reader = body.getReader();
    try {
      expect(capacity).toEqual([!backpressure]);
      if (backpressure) await expect(reader.read()).rejects.toBe(failure);
      else {
        expect((await reader.read()).done).toBe(false);
        expect(await reader.read()).toEqual({ value: marker, done: false });
        expect((await reader.read()).done).toBe(true);
      }
    } finally {
      reader.releaseLock();
    }
  },
);

for (const coalesced of [false, true]) {
  test.each([1, 2, 5])(
    `property: first-text attribution follows %i tool blocks (coalesced=${coalesced})`,
    async (count) => {
      const stop = new AbortController();
      let firstTextEnqueued = false;
      const trace = {
        observeHeaders() {},
        bindProviderRequestId() {},
        markUpstreamFirstText() {},
        observeUpstream() {},
        markFirstTextEnqueued() {
          firstTextEnqueued = true;
        },
        observeEnqueued(chunk: Uint8Array) {
          if (!carriesMessagesText(chunk)) return false;
          firstTextEnqueued = true;
          return true;
        },
      };
      const settled: unknown[] = [];
      const parts = [
        ...Array.from({ length: count }, (_, index) => ({
          functionCall: { id: `call_${index}`, name: "lookup", args: {} },
        })),
        { text: "first visible text" },
      ];
      const source = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const frame of [
            { candidates: [{ index: 0, content: { parts: [] } }] },
            ...(coalesced ? [parts] : parts.map((part) => [part])).map((group) => ({
              candidates: [{ index: 0, content: { parts: group } }],
            })),
            {
              candidates: [{ index: 0, finishReason: "STOP" }],
              usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 6 },
            },
          ])
            controller.enqueue(encodeSSE(frame));
          controller.close();
        },
      }).getReader();
      const reader = createStreamChunkReader(source, 1000, () => stop.abort(), stop.signal);
      const context = {
        accounting: { noteBusinessOutput() {} },
        request: {
          deps: { config: { streamEstimatedSettlement: false } },
          operation: "messages",
          requestId: "mock_trace",
          model: { name: "m" },
          clientBody: {},
        },
        candidate: { route: { plugin_pipeline: [] } },
        pricing: { usageForOperation: (usage: Usage | undefined) => usage ?? null },
        prepared: {
          resolvedProvider: { kind: "DECLARATIVE" },
          upstreamProtocol: "gemini",
          usageDialect: "gemini",
          streamFraming: { createDecoder: () => new SSEParser() },
          mergedOverrides: { error_rules: [], usage_aliases: [] },
        },
        preRequestAudit: [],
        telemetry: {
          requestTrace: trace,
          confirmUpstreamTerminal() {},
          excludeRoutingProcessing() {},
          emitAccessLog() {},
        },
      };
      const stream = {
        context,
        signal: stop.signal,
        durationTimeout: undefined,
        clientCancelled: () => false,
        confirmProbe() {},
        read: (chunks: typeof reader) => chunks.read(),
        async complete(usage: Usage) {
          settled.push(usage);
        },
        async fail(error: unknown) {
          throw error;
        },
        confirmFirstContent() {},
      } as unknown as RelayedStreamAttempt;
      let recordedText: boolean | undefined;
      const response = createStreamRelay(
        (writer) =>
          relayConversationStream(
            stream,
            {
              ...writer,
              async enqueue(chunk: Uint8Array, knownHasText?: boolean) {
                const before = firstTextEnqueued;
                await writer.enqueue(chunk, knownHasText);
                if (!before && firstTextEnqueued) {
                  recordedText = new SSEParser()
                    .feed(chunk, true)
                    .some(
                      ({ event, data }) =>
                        event === "content_block_delta" &&
                        JSON.parse(data).delta?.text === "first visible text",
                    );
                }
              },
            },
            reader,
            source,
            "messages",
            undefined,
          ),
        {
          signal: stop.signal,
          cancel: () => stop.abort(),
          fail: async () => {},
          abortedFrame: () => undefined,
          finish: () => reader.dispose(),
          onEnqueued: trace.observeEnqueued,
          onFirstTextEnqueued: trace.markFirstTextEnqueued,
        },
      );
      const body = await new Response(response).text();
      expect(body).toContain("first visible text");
      expect(settled).toEqual([{ input_tokens: "3", output_tokens: "6" }]);
      expect(recordedText).toBe(true);
    },
  );
}
