import { GatewayError, object } from "@gateway/contracts";
import {
  createProviderMediaStream,
  evaluateErrorRules,
  isConversationalOperation,
  matchesMediaStreamTerminal,
} from "@gateway/plugin-engine";
import type { MatchedProviderError } from "@gateway/plugin-engine";
import {
  encodeSSE,
  formatProtocolSseError,
  hasConversationCompletion,
  hasChoiceFinishReason,
  parseProviderJson,
} from "@gateway/protocol";
import type { PlaintextStats, SSEEvent } from "@gateway/protocol";
import { createStreamChunkReader, createTerminalBuffer } from "../stream-relay.ts";
import type { StreamWriter } from "../stream-relay.ts";
import { isReviewedOperation } from "../upstream-stream.ts";
import { streamFailureMessage } from "./http.ts";
import { observeClientChunkPlaintext } from "./provider-stream.ts";
import { openStreamReview, settleBlockedStream } from "./stream-review.ts";
import { buildUsageForOperation, streamUsageForSettlement } from "./usage.ts";
import type { StreamResponse } from "./attempt-response.ts";

const utf8Encoder = new TextEncoder();

export async function relayMediaStream(
  stream: StreamResponse,
  controller: StreamWriter,
  chunkReader: ReturnType<typeof createStreamChunkReader> | null,
) {
  const {
    context: {
      request: { deps, operation, requestId },
      accounting,
      telemetry,
      candidate: cand,
      customer: candBilling,
      prepared,
      upstreamStatus,
      authorizedImages,
      preRequestAudit,
      latencyMs,
      startedAt,
      describeFailure,
      observeAttemptSuccess,
      observeAttemptFailure,
    },
    tracedUpstreamProtocol,
    streamSignal,
    settle,
    markProbeDone,
    clientCancelled,
  } = stream;
  const { usageDialect } = prepared;
  const { error_rules: errorRules, media_stream_terminal: mediaTerminal } =
    prepared.mergedOverrides;
  const decoder = prepared.streamFraming.createDecoder();
  const media = createProviderMediaStream(operation, usageDialect, prepared.mergedOverrides);
  const heldChunks = createTerminalBuffer(deps.config.maxBodyBytes);
  let terminal = false;
  let holdingResults = false;
  let sawDone = false;
  const review = isReviewedOperation(operation) ? openStreamReview(stream, operation) : null;
  const outputStats: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  let outputChars = 0;
  let blockedEarly = false;
  const failure: { provider?: MatchedProviderError } = {};
  async function reviewEvent(
    moderation: NonNullable<typeof review>,
    event: SSEEvent,
    parsed: Record<string, unknown> | undefined,
  ) {
    if (!event.data) return;
    const body =
      event.data === "[DONE]" ? event.data : (parsed ?? object(parseProviderJson(event.data)));
    if (typeof body !== "string" && isReviewedOperation(operation))
      observeClientChunkPlaintext(
        outputStats,
        operation,
        body,
        prepared.mergedOverrides.chatReasoningPath,
      );
    const name = event.event === "message" ? undefined : event.event;
    const result = await moderation.consume(encodeSSE(body, name), holdingResults);
    outputChars += result.chars;
    if (result.blocked) blockedEarly = true;
    else for (const frame of result.output) await controller.enqueue(frame.chunk, frame.hasText);
  }
  let failureRecorded = false;
  const processEvent = (event: SSEEvent) => {
    if (sawDone && event.data) {
      throw new GatewayError(
        502,
        "unexpected_trailing_event",
        "Upstream sent media data after [DONE]",
      );
    }
    const namedFailure = operation === "responses" && event.event === "response.failed";
    if (namedFailure && !event.data.trimStart().startsWith("{"))
      throw new GatewayError(502, "provider_stream_error", "Provider reported a stream error");
    if (event.event === "error" && !event.data.trimStart().startsWith("{")) {
      throw new GatewayError(
        502,
        "upstream_stream_error",
        "Upstream reported a media stream error",
      );
    }
    const namedTerminal = matchesMediaStreamTerminal(mediaTerminal, event.event);
    let parsed: Record<string, unknown> | undefined;
    if (event.data === "[DONE]") {
      terminal = true;
      sawDone = true;
    } else if (event.data && (!namedTerminal || event.data.trimStart().startsWith("{"))) {
      parsed = object(parseProviderJson(event.data));
      const providerError = evaluateErrorRules(upstreamStatus, parsed, errorRules);
      if (
        providerError ||
        namedFailure ||
        (operation === "responses" && parsed.type === "response.failed") ||
        event.event === "error" ||
        parsed.type === "error" ||
        parsed.error
      ) {
        telemetry.recordAttemptFailure(
          "upstream_stream_error",
          providerError?.retry_kind ?? "protocol",
          describeFailure?.(parsed),
        );
        failureRecorded = true;
        if (providerError) failure.provider = providerError;
        throw new GatewayError(
          providerError?.http_status ??
            (providerError?.retry_kind === "client_error"
              ? 400
              : providerError?.retry_kind === "rate_limit"
                ? 429
                : 502),
          "upstream_stream_error",
          providerError?.message ?? "Upstream reported a media stream error",
        );
      }
    }
    const { completed, imageResult } = media.observe(event, parsed);
    terminal ||= completed;
    holdingResults ||=
      terminal ||
      imageResult ||
      (!!parsed &&
        isConversationalOperation(operation) &&
        hasConversationCompletion(operation, parsed)) ||
      (operation === "completions" && !!parsed && hasChoiceFinishReason(parsed));
    if (review) return reviewEvent(review, event, parsed);
    const bytes = utf8Encoder.encode(event.wire);
    if (!holdingResults) return controller.enqueue(bytes);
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
      let step: Awaited<ReturnType<typeof chunkReader.read>>;
      try {
        step = await chunkReader.read();
      } catch (error) {
        if (!review?.isBlocked()) throw error;
        blockedEarly = true;
        break;
      }
      if (step.done) break;
      await processEvents(step.value);
    }
    if (clientCancelled()) {
      await review?.cancelPending();
      await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(499, "client_aborted");
      return;
    }
    if (!blockedEarly) await processEvents(new Uint8Array(), true);
    if (!blockedEarly && !review?.isBlocked() && (!terminal || decoder.incomplete)) {
      throw new GatewayError(
        502,
        "stream_interrupted",
        "Media stream ended without a complete terminal event",
      );
    }
    const decision = await review?.finalize();
    const audit = decision ? [...preRequestAudit, ...decision.audit] : preRequestAudit;
    if (decision?.blocked) {
      const observed = streamUsageForSettlement(media.usage, terminal);
      const { output_tokens: _provisional, ...input } = observed ?? {};
      await settleBlockedStream(stream, controller, decision, {
        usage: operation === "messages" && !terminal ? input : observed,
        outputChars,
        outputStats,
        audit,
      });
      return;
    }
    const releasedChunks = review?.prepareTerminal() ?? heldChunks;
    const usage = buildUsageForOperation(
      operation,
      candBilling.price,
      cand.costPrice,
      media.usage,
      media.imageCount,
      authorizedImages,
      candBilling.customerSnapshot,
      candBilling.supplierSnapshot,
      candBilling.meteredAllowedHostedTools,
    );
    if (!usage) {
      await accounting.finalizeHold("unknown");
      telemetry.recordAttemptFailure("invalid_upstream_usage", "protocol");
      deps.metrics.recordUpstreamError(cand.channel.name, "invalid_upstream_usage");
      markProbeDone();
      observeAttemptFailure("retryable", undefined, latencyMs);
      telemetry.emitAccessLog(502, "invalid_upstream_usage");
      await controller.enqueue(
        formatProtocolSseError(
          operation,
          502,
          "invalid_upstream_usage",
          "Media stream completed without usage",
          requestId,
        ),
      );
      controller.close();
      return;
    }
    await settle({
      usage,
      plugin_audit: audit,
      charge_policy: "CHARGE_CUSTOMER",
      moderation_blocked: false,
    });
    markProbeDone();
    observeAttemptSuccess(latencyMs);
    for (const ch of releasedChunks) await controller.enqueue(ch);
    telemetry.emitAccessLog(200, null);
    controller.close();
  } catch (err) {
    await review?.cancelPending();
    const abortedByClient = clientCancelled();
    if (accounting.isSettled) {
      if (abortedByClient) telemetry.emitAccessLog(499, "client_aborted");
      return;
    }
    await accounting.finalizeHold("unknown");
    if (abortedByClient) {
      telemetry.emitAccessLog(499, "client_aborted");
      return;
    }
    const status = err instanceof GatewayError ? err.status : 502;
    const code = err instanceof GatewayError ? err.code : "stream_interrupted";
    const kind = failure.provider?.retry_kind ?? "retryable";
    if (code !== "ledger_commit_failed" && !streamSignal.aborted && kind !== "client_error") {
      if (!failureRecorded) telemetry.recordAttemptFailure(code);
      deps.metrics.recordUpstreamError(cand.channel.name, "media_stream_error");
      markProbeDone();
      observeAttemptFailure(kind, failure.provider?.retry_after_ms, performance.now() - startedAt);
    }
    telemetry.emitAccessLog(status, code);
    try {
      await controller.enqueue(
        formatProtocolSseError(operation, status, code, streamFailureMessage(err), requestId),
      );
      controller.close();
    } catch {
      void 0;
    }
  }
}
