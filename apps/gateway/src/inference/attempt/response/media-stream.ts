import { GatewayError } from "@gateway/contracts";
import { object } from "@gateway/ai/values";
import {
  createProviderRelayStream,
  createTerminalBuffer,
  encodeSSE,
  isReviewedOperation,
  parseProviderJson,
  streamUsageForSettlement,
  type SSEEvent,
  UpstreamStreamError,
} from "@gateway/ai";
import { createStreamChunkReader, type StreamWriter } from "../stream-relay.ts";
import { openStreamReview, settleBlockedStream } from "./stream-review.ts";
import type { RelayedStreamAttempt } from "./stream-attempt.ts";

const utf8Encoder = new TextEncoder();

export async function relayMediaStream(
  stream: RelayedStreamAttempt,
  controller: StreamWriter,
  chunkReader: ReturnType<typeof createStreamChunkReader> | null,
) {
  const {
    context: {
      request: { deps, operation },
      telemetry,
      pricing,
      prepared,
      upstreamStatus,
      authorizedImages,
      preRequestAudit,
      describeFailure,
      observeResponse,
    },
    tracedUpstreamProtocol,
  } = stream;
  const decoder = prepared.streamFraming.createDecoder();
  const relay = createProviderRelayStream(
    operation,
    prepared.usageDialect,
    prepared.mergedOverrides,
    upstreamStatus,
    observeResponse,
  );
  const { media, outputStats } = relay;
  const heldChunks = createTerminalBuffer(deps.config.maxBodyBytes);
  const review = isReviewedOperation(operation) ? openStreamReview(stream, operation) : null;
  let outputChars = 0;
  let blockedEarly = false;
  async function reviewEvent(
    moderation: NonNullable<typeof review>,
    event: SSEEvent,
    parsed: Record<string, unknown> | undefined,
    hold: boolean,
  ) {
    if (!event.data) return;
    const body =
      event.data === "[DONE]" ? event.data : (parsed ?? object(parseProviderJson(event.data)));
    const name = event.event === "message" ? undefined : event.event;
    const result = await moderation.consume(encodeSSE(body, name), hold);
    outputChars += result.chars;
    if (result.blocked) blockedEarly = true;
    else for (const frame of result.output) await controller.enqueue(frame.chunk, frame.hasText);
  }
  const processEvent = (event: SSEEvent) => {
    const { parsed, hold } = relay.observe(event);
    if (review) return reviewEvent(review, event, parsed, hold);
    const bytes = utf8Encoder.encode(event.wire);
    if (!hold) return controller.enqueue(bytes);
    heldChunks.push(bytes);
  };
  try {
    if (!chunkReader) {
      throw new GatewayError(502, "empty_stream", "Upstream returned empty body");
    }
    const processEvents = async (chunk: Uint8Array, final = false) => {
      const { events, error: framingError } = decoder.read(chunk, final);
      telemetry.requestTrace?.observeUpstream(events, tracedUpstreamProtocol);
      for (const event of events) {
        const enqueue = processEvent(event);
        if (enqueue) await enqueue;
        if (blockedEarly) break;
      }
      if (!blockedEarly && framingError) throw framingError;
    };
    while (!blockedEarly) {
      const step = await stream.read(chunkReader, () => review?.isBlocked() === true);
      if (!step) {
        blockedEarly = true;
        break;
      }
      if (step.done) break;
      await processEvents(step.value);
    }
    if (stream.clientCancelled()) {
      await review?.cancelPending();
      await stream.concludeCancelled();
      return;
    }
    if (!blockedEarly) await processEvents(new Uint8Array(), true);
    if (!blockedEarly && !review?.isBlocked()) {
      relay.assertComplete(decoder.incomplete);
      telemetry.confirmUpstreamTerminal("protocol_complete");
    }
    const decision = await review?.finalize();
    const audit = decision ? [...preRequestAudit, ...decision.audit] : preRequestAudit;
    if (decision?.blocked) {
      await settleBlockedStream(stream, controller, decision, {
        usage: streamUsageForSettlement(media.usage, false),
        outputChars,
        outputStats,
        audit,
      });
      return;
    }
    const releasedChunks = review?.prepareTerminal() ?? heldChunks;
    const usage = pricing.usageForOperation(media.usage, media.imageCount, authorizedImages);
    if (!usage) {
      await stream.failMissingUsage(controller, { usage: media.usage, finalOutputUsage: true });
      return;
    }
    await stream.complete(usage, audit, false);
    for (const ch of releasedChunks) await controller.enqueue(ch);
    telemetry.emitAccessLog(200, null);
    controller.close();
  } catch (err) {
    if (relay.failedFrame && !(err instanceof UpstreamStreamError))
      telemetry.recordAttemptFailure(
        "upstream_stream_error",
        "protocol",
        describeFailure?.(relay.failedFrame),
      );
    await review?.cancelPending();
    await stream.fail(err, controller, {
      describe: () => relay.failedFrame && describeFailure?.(relay.failedFrame),
    });
  }
}
