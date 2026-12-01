import { expect, test } from "bun:test";
import { encodeSSE, SSEParser } from "@gateway/protocol";
import { createRequestTrace } from "../first-text-trace.ts";
import type { StreamResponse } from "../inference/attempt-response.ts";
import { relayConversationStream } from "../inference/conversation-stream.ts";
import { createStreamChunkReader, createStreamRelay } from "../stream-relay.ts";

for (const coalesced of [false, true]) {
  test.each([1, 2, 5])(
    `property: first-text attribution follows %i tool blocks (coalesced=${coalesced})`,
    async (count) => {
      const stop = new AbortController();
      const trace = createRequestTrace(performance.now(), "messages");
      const price = { basis: "REQUEST_COMPLETION" };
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
      const stream = {
        context: {
          request: {
            deps: { config: { streamEstimatedSettlement: false } },
            operation: "messages",
            requestId: "mock_trace",
            model: { name: "m" },
            clientBody: {},
          },
          candidate: { route: { plugin_pipeline: [] }, costPrice: price },
          customer: { price },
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
            excludeRoutingProcessing() {},
            noteRoutingOutcome() {},
            emitAccessLog() {},
          },
          observeAttemptSuccess() {},
        },
        streamSignal: stop.signal,
        clientCancelled: () => false,
        confirmStreamProbe() {},
        markProbeDone() {},
        async settle(record: { usage: unknown }) {
          settled.push(record.usage);
        },
      } as unknown as StreamResponse;
      let recordedText: boolean | undefined;
      const response = createStreamRelay(
        (writer) =>
          relayConversationStream(
            stream,
            {
              ...writer,
              async enqueue(chunk, knownHasText) {
                const before = trace.measurement.enqueued;
                await writer.enqueue(chunk, knownHasText);
                if (before === undefined && trace.measurement.enqueued !== undefined) {
                  const frames = new SSEParser().feed(chunk, true);
                  recordedText = frames.some(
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
