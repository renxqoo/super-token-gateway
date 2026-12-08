import { ModelError, type Protocol } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import {
  isNamedStreamFailure,
  parseProviderSseObject,
  UpstreamStreamError,
  type SSEEvent,
  type StreamFrames,
} from "@gateway/ai";
import type { AttemptContext } from "../host.ts";
import type { ProviderErrorDetail } from "../observation.ts";
import { openConversationFrames, type ConversationFrame } from "./conversation-frames.ts";

const MAX_OPENING_BYTES = 1024 * 1024;
const EMPTY_BYTES = new Uint8Array(0);

export class StreamOpeningRejection extends UpstreamStreamError {
  constructor(
    error: UpstreamStreamError,
    readonly detail: ProviderErrorDetail | undefined,
  ) {
    super(error.provider, error.message);
  }
}

type OpeningBatch = StreamFrames & { next: number; final: boolean; remainder?: Uint8Array };
export type ConversationOpening = ReturnType<typeof openConversationFrames> & {
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  frames: ConversationFrame[];
  batch: OpeningBatch;
  firstContentAt?: number;
  deferredError?: { event: SSEEvent; error: ModelError };
  dispose(reason?: unknown): Promise<void>;
};

export async function readConversationOpening(
  context: AttemptContext,
  protocol: Protocol,
  waitForContent: boolean,
  checksProviderError: boolean,
  source: ReadableStream<Uint8Array> | null,
  buffered: Uint8Array | undefined,
): Promise<ConversationOpening> {
  const { attempt, telemetry, prepared } = context;
  const stream = openConversationFrames(context, protocol);
  const { decoder, provider, adapt } = stream;
  const reader = source?.getReader();
  const signal = attempt.signal();
  const abortRead = () => void reader?.cancel(signal.reason).catch(() => undefined);
  const dispose = async (reason?: unknown) => {
    if (!reader) return;
    try {
      await reader.cancel(reason).catch(() => undefined);
    } finally {
      reader.releaseLock();
    }
  };
  const checkDeadline = (at = performance.now()) => {
    if (waitForContent && at >= attempt.deadlineMs && !signal.aborted)
      attempt.abort(new Error("attempt_timeout"));
    signal.throwIfAborted();
  };
  const frames: ConversationFrame[] = [];
  let remainingBytes = MAX_OPENING_BYTES;
  let retainedBytes = 0;
  signal.addEventListener("abort", abortRead, { once: true });
  try {
    while (true) {
      checkDeadline();
      const step = reader ? await reader.read() : undefined;
      checkDeadline();
      const bytes = step?.value ?? buffered ?? EMPTY_BYTES;
      const final = step === undefined || step.done === true;
      const inspected =
        bytes.byteLength > remainingBytes ? bytes.subarray(0, remainingBytes) : bytes;
      const remainder = inspected === bytes ? undefined : bytes.subarray(remainingBytes);
      const batch: OpeningBatch = {
        ...decoder.read(inspected, final && remainder === undefined),
        next: 0,
        final,
        ...(remainder && { remainder }),
      };
      remainingBytes -= inspected.byteLength;
      if (adapt) telemetry.requestTrace?.observeUpstream(batch.events, prepared.upstreamProtocol);
      for (; batch.next < batch.events.length;) {
        const event: SSEEvent = batch.events[batch.next++]!;
        if (!event.data && !isNamedStreamFailure(event.event)) continue;
        let delivery = false;
        let sourceText = false;
        const firstAdded = frames.length;
        try {
          if (adapt) {
            for (const part of await adapt(event, true, signal)) {
              if (part.frame.chunks.length) frames.push(part);
              delivery ||= part.frame.hasDeliverableContent === true;
              sourceText ||= part.frame.hasSourceText === true;
            }
          } else {
            if (waitForContent && event.event === "ping") {
              if (checksProviderError) {
                let data: Record<string, unknown> | undefined;
                try {
                  data = parseProviderSseObject(event);
                } catch {}
                if (data) provider.consume(event, false, data);
              }
              continue;
            }
            const frame = provider.consume(event, true);
            if (frame.chunks.length) frames.push({ frame, held: provider.holdTerminal });
            delivery = frame.hasDeliverableContent === true;
            sourceText = frame.hasSourceText === true;
          }
        } catch (error) {
          if (error instanceof ModelError && error.code === "provider_stream_error") {
            attempt.cancelTimeout();
            return { ...stream, reader, frames, batch, dispose, deferredError: { event, error } };
          }
          throw error;
        }
        const observedAt = performance.now();
        checkDeadline(observedAt);
        if (sourceText) telemetry.requestTrace?.markUpstreamFirstText();
        if (delivery) telemetry.observeRoutingContent();
        if (
          waitForContent &&
          !delivery &&
          (provider.protocolComplete || (!adapt && provider.terminal))
        )
          provider.assertComplete();
        if (!waitForContent || delivery || provider.protocolComplete) {
          attempt.cancelTimeout();
          return {
            ...stream,
            reader,
            frames,
            batch,
            dispose,
            ...(delivery && { firstContentAt: observedAt }),
          };
        }
        for (let i = firstAdded; i < frames.length; i++)
          for (const chunk of frames[i]!.frame.chunks) retainedBytes += chunk.byteLength;
        if (retainedBytes > MAX_OPENING_BYTES) break;
      }
      if (batch.error) throw batch.error;
      if (remainingBytes === 0 || retainedBytes > MAX_OPENING_BYTES)
        throw new GatewayError(
          502,
          "upstream_stream_error",
          "Upstream stream prelude exceeds limit",
        );
      if (final) {
        if (!waitForContent) return { ...stream, reader, frames, batch, dispose };
        throw new GatewayError(
          502,
          "stream_truncated",
          "Upstream ended before sending stream content",
        );
      }
    }
  } catch (error) {
    attempt.cancelTimeout();
    await dispose(error);
    if (error instanceof UpstreamStreamError)
      throw new StreamOpeningRejection(error, context.describeFailure?.(stream.failureBody));
    throw error;
  } finally {
    signal.removeEventListener("abort", abortRead);
  }
}
