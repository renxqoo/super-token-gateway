import { enableStreamTokenizer } from "./stream-tokenizer.ts";
import { isConversationalOperation } from "@gateway/plugin-engine";
import { GatewayError } from "@gateway/contracts";
import type { Protocol } from "@gateway/kernel";
import { formatProtocolSseError, SSEParser, StreamTranslator } from "@gateway/protocol";
import type { SSEEvent } from "@gateway/protocol";
import { createStreamChunkReader, createStreamRelay } from "../stream-relay.ts";
import type { StreamAliasedUsage } from "../upstream-payload.ts";
import { translateProviderFrame } from "./provider-stream.ts";
import { channelResponseHeaders, streamFailureMessage } from "./http.ts";
import type { AttemptResponse, StreamResponse } from "./attempt-response.ts";
import type { WasmPrelude } from "./stream-prelude.ts";
import { channelFailureKind } from "./telemetry.ts";
import { canEstimateStreamSettlementError } from "./usage.ts";
import {
  readStreamBillingEvidence,
  resolveStreamUsage,
  settleInterruptedStream,
} from "./interrupted-stream-settlement.ts";
import { relayMediaStream } from "./media-stream.ts";
import { relayConversationStream } from "./conversation-stream.ts";

async function respondToFastBufferedSse(
  context: AttemptResponse,
  fastSseBody: Uint8Array,
  headers: Record<string, string>,
  takeProbe: () => symbol | undefined,
): Promise<Response> {
  const {
    request: { c, deps, requestId, operation, model, includeChatUsage },
    resources,
    telemetry,
    accounting,
    attempt,
    candidate: cand,
    prepared,
    pluginSignal,
    preRequestAudit,
    observeAttemptSuccess,
    observeAttemptFailure,
    describeFailure,
    describeEventFailure,
    latencyMs,
    startedAt,
  } = context;
  const streamProbe = takeProbe();
  let streamProbeDone = false;
  let streamFailed = false;
  let invalidTrailingFrame = false;
  let translating: SSEEvent | undefined;
  let translator: StreamTranslator | undefined;
  let streamAliasUsage: StreamAliasedUsage | undefined;
  const nonTerminalChunks: Uint8Array[] = [];
  let nonTerminalBytes = 0;
  let sawFirstText = false;
  const buildErrorBody = (errorFrame: Uint8Array): BodyInit => {
    if (nonTerminalChunks.length === 0) return errorFrame as BodyInit;
    const parts = [...nonTerminalChunks, errorFrame];
    const body = Buffer.concat(parts, nonTerminalBytes + errorFrame.byteLength);
    if (telemetry.requestTrace && telemetry.trackFirstText) {
      if (sawFirstText) telemetry.requestTrace.markFirstTextEnqueued();
      telemetry.requestTrace.observeEnqueued(body);
    }
    return body as BodyInit;
  };
  attempt.finishExchange();
  const releaseRequest = resources.handToStream();
  deps.metrics.activeStreams++;
  try {
    if (pluginSignal.aborted) {
      await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(503, "plugin_revoked");
      return new Response(
        formatProtocolSseError(
          operation,
          503,
          "plugin_revoked",
          pluginSignal.reason.message,
          requestId,
        ) as BodyInit,
        { status: 200, headers },
      );
    }
    const parser = new SSEParser();
    translator = new StreamTranslator(
      prepared.upstreamProtocol!,
      operation as Protocol,
      prepared.usageDialect,
      model.name,
      {
        cachePartition: prepared.mergedOverrides.usage_cache_partition,
        reasoningPath: prepared.mergedOverrides.chatReasoningPath,
        eagerInputTools: prepared.eagerInputTools,
        thinkingDisplay: prepared.thinkingDisplay,
        includeChatUsage,
      },
    );
    if (cand.route.adapter_overrides?.tokenizer)
      enableStreamTokenizer(context, translator.observedOutput);
    const { events, error: framingError } = parser.read(fastSseBody, true);
    const terminalChunks: Uint8Array[] = [];
    let terminalBytes = 0;
    for (let i = 0; i < events.length; i++) {
      const event = events[i]!;
      if (describeFailure) translating = event;
      const { frame: translated, aliases } = translateProviderFrame(
        context,
        translator,
        event,
        streamAliasUsage,
      );
      translating = undefined;
      streamAliasUsage = aliases;
      if (translated.hasSourceText) telemetry.requestTrace?.markUpstreamFirstText();
      if (translated.hasSourceContent) telemetry.observeRoutingContent();
      if (translated.hasTargetText) sawFirstText = true;
      if (streamProbe && !streamProbeDone && translated.chunks.length && event.event !== "error") {
        streamProbeDone = true;
        observeAttemptSuccess(latencyMs);
      }
      const isTerminal = translated.terminal || translator.holdTerminal;
      for (let j = 0; j < translated.chunks.length; j++) {
        const chunk = translated.chunks[j]!;
        if (isTerminal) {
          terminalChunks.push(chunk);
          terminalBytes += chunk.byteLength;
        } else {
          nonTerminalChunks.push(chunk);
          nonTerminalBytes += chunk.byteLength;
        }
      }
    }
    if (framingError) {
      invalidTrailingFrame = translator.terminal;
      throw framingError;
    }
    if (parser.incomplete) {
      invalidTrailingFrame = translator.terminal;
      throw new GatewayError(
        502,
        "stream_interrupted",
        "Upstream ended with an incomplete stream frame",
      );
    }
    translator.assertComplete();
    const { usage: combinedStreamUsage, finalOutputUsage } = readStreamBillingEvidence(
      translator,
      streamAliasUsage,
    );
    const settledUsage = await resolveStreamUsage(
      context,
      { usage: combinedStreamUsage, finalOutputUsage },
      translator.observedOutput,
      true,
    );
    const usage = settledUsage?.usage;
    const estimatedSettlement = settledUsage?.estimated;
    const audit = settledUsage?.audit ? [...preRequestAudit, settledUsage.audit] : preRequestAudit;
    if (!usage) {
      streamFailed = true;
      deps.metrics.recordUpstreamError(cand.channel.name, "missing_usage");
      streamProbeDone = true;
      observeAttemptFailure("retryable", undefined, performance.now() - startedAt);
      await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(502, "invalid_upstream_usage");
      return new Response(
        buildErrorBody(
          formatProtocolSseError(
            operation,
            502,
            "invalid_upstream_usage",
            "Stream finished without usage metadata",
            requestId,
          ),
        ),
        { status: 200, headers },
      );
    }
    const finalized = translator.finalize(operation === "chat" ? usage : combinedStreamUsage);
    for (let j = 0; j < finalized.length; j++) {
      const chunk = finalized[j]!;
      terminalChunks.push(chunk);
      terminalBytes += chunk.byteLength;
    }
    if (pluginSignal.aborted) {
      await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(503, "plugin_revoked");
      return new Response(
        buildErrorBody(
          formatProtocolSseError(
            operation,
            503,
            "plugin_revoked",
            pluginSignal.reason.message,
            requestId,
          ),
        ),
        { status: 200, headers },
      );
    }
    if (resources.serverInterrupted(true)) {
      const quotaLost = resources.quotaLost(true);
      await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(503, quotaLost ? "rate_limit_unavailable" : "stream_interrupted");
      return new Response(
        buildErrorBody(
          formatProtocolSseError(
            operation,
            503,
            quotaLost ? "rate_limit_unavailable" : "stream_interrupted",
            quotaLost ? "Shared concurrency permit was revoked" : "Gateway interrupted the stream",
            requestId,
          ),
        ),
        { status: 200, headers },
      );
    }
    if (c.req.raw.signal.aborted) {
      await context.settle({
        usage,
        plugin_audit: audit,
        charge_policy: "CHARGE_CUSTOMER",
        moderation_blocked: false,
        allowAfterClientAbort: true,
      });
      if (estimatedSettlement) telemetry.noteEstimatedUsage();
      streamProbeDone = true;
      observeAttemptSuccess(latencyMs);
      telemetry.emitAccessLog(499, "client_aborted");
      return new Response(null, { status: 499 });
    }
    telemetry.noteRoutingOutcome("complete");
    await context.settle({
      usage,
      plugin_audit: audit,
      charge_policy: "CHARGE_CUSTOMER",
      moderation_blocked: false,
    });
    if (estimatedSettlement) telemetry.noteEstimatedUsage();
    streamProbeDone = true;
    observeAttemptSuccess(latencyMs);
    if (pluginSignal.aborted) {
      telemetry.emitAccessLog(503, "plugin_revoked");
      return new Response(
        buildErrorBody(
          formatProtocolSseError(
            operation,
            503,
            "plugin_revoked",
            pluginSignal.reason.message,
            requestId,
          ),
        ),
        { status: 200, headers },
      );
    }
    if (resources.serverInterrupted(true)) {
      const quotaLost = resources.quotaLost(true);
      telemetry.emitAccessLog(503, quotaLost ? "rate_limit_unavailable" : "stream_interrupted");
      return new Response(
        buildErrorBody(
          formatProtocolSseError(
            operation,
            503,
            quotaLost ? "rate_limit_unavailable" : "stream_interrupted",
            quotaLost ? "Shared concurrency permit was revoked" : "Gateway interrupted the stream",
            requestId,
          ),
        ),
        { status: 200, headers },
      );
    }
    const totalBytes = nonTerminalBytes + terminalBytes;
    const totalChunks = nonTerminalChunks.length + terminalChunks.length;
    let body: Uint8Array;
    if (totalChunks === 0) {
      body = new Uint8Array(0);
    } else if (totalChunks === 1) {
      body = nonTerminalChunks.length === 1 ? nonTerminalChunks[0]! : terminalChunks[0]!;
    } else if (terminalChunks.length === 0) {
      body = Buffer.concat(nonTerminalChunks, totalBytes);
    } else if (nonTerminalChunks.length === 0) {
      body = Buffer.concat(terminalChunks, totalBytes);
    } else {
      body = Buffer.concat([...nonTerminalChunks, ...terminalChunks], totalBytes);
    }
    if (telemetry.requestTrace && telemetry.trackFirstText) {
      if (sawFirstText) telemetry.requestTrace.markFirstTextEnqueued();
      if (body.byteLength > 0) telemetry.requestTrace.observeEnqueued(body);
    }
    telemetry.emitAccessLog(200, null);
    return new Response(body as BodyInit, { status: 200, headers });
  } catch (err) {
    const abortedByClient = c.req.raw.signal.aborted;
    const status = err instanceof GatewayError ? err.status : 502;
    const code = err instanceof GatewayError ? err.code : "stream_interrupted";
    if (!streamFailed && !accounting.isSettled) {
      const settled =
        translator &&
        !translator.failed &&
        !invalidTrailingFrame &&
        canEstimateStreamSettlementError(code) &&
        (await settleInterruptedStream(
          context,
          () => readStreamBillingEvidence(translator!, streamAliasUsage),
          translator.observedOutput,
        ));
      if (!settled) {
        await accounting.finalizeHold("unknown");
      }
      if (
        !abortedByClient &&
        !pluginSignal.aborted &&
        !resources.serverInterrupted(true) &&
        code !== "ledger_commit_failed"
      ) {
        const details =
          code === "provider_stream_error" && translating
            ? (describeEventFailure?.(translating.data) ?? describeFailure?.())
            : undefined;
        telemetry.recordAttemptFailure(code, channelFailureKind(code), details);
        deps.metrics.recordUpstreamError(cand.channel.name, "stream_interrupted");
        streamProbeDone = true;
        observeAttemptFailure("retryable", undefined, performance.now() - startedAt);
      }
    }
    if (abortedByClient) {
      telemetry.emitAccessLog(499, "client_aborted");
      return new Response(null, { status: 499 });
    }
    telemetry.emitAccessLog(status, code);
    const message = streamFailureMessage(err);
    return new Response(
      buildErrorBody(formatProtocolSseError(operation, status, code, message, requestId)),
      { status: 200, headers },
    );
  } finally {
    deps.metrics.activeStreams--;
    if (!streamProbeDone && streamProbe) deps.router.releaseProbe(cand.channel.id, streamProbe);
    releaseRequest();
  }
}

export function respondToStream(
  context: AttemptResponse,
  upstreamBody: ReadableStream<Uint8Array> | null,
  tracedUpstreamProtocol: Protocol | null,
  wasmPrelude: WasmPrelude | undefined,
  isWasmStreamProvider: boolean,
  takeProbe: () => symbol | undefined,
  baseAttemptTimeoutMs: number,
  fastSseBody?: Uint8Array,
): Response | Promise<Response> {
  const {
    request: { c, deps, state, requestId, trace, operation, maxStreamDurationMs },
    resources,
    telemetry,
    accounting,
    attempt,
    candidate,
    prepared,
    pluginSignal,
    observeAttemptSuccess,
    latencyMs,
  } = context;
  telemetry.setStage("stream");
  let headers: Record<string, string>;
  try {
    headers = channelResponseHeaders(requestId, trace, candidate.channel, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      ...(prepared.droppedFields.length > 0
        ? { "x-gateway-dropped-fields": prepared.droppedFields.join(",") }
        : {}),
    });
  } catch (error) {
    attempt.abort(error);
    void upstreamBody?.cancel(error).catch(() => undefined);
    throw error;
  }
  const isConversation =
    isConversationalOperation(operation) &&
    (prepared.upstreamProtocol !== null || isWasmStreamProvider);
  if (
    fastSseBody !== undefined &&
    isConversation &&
    candidate.route.plugin_pipeline.length === 0 &&
    !isWasmStreamProvider &&
    !prepared.streamFraming.binary &&
    prepared.upstreamProtocol !== null
  ) {
    return respondToFastBufferedSse(context, fastSseBody, headers, takeProbe);
  }
  const resolvedUpstreamBody =
    upstreamBody ?? (fastSseBody !== undefined ? new Response(fastSseBody as BodyInit).body : null);
  const streamProbe = takeProbe();

  attempt.cancelTimeout();
  const streamLinked = resources.link([c.req.raw.signal, pluginSignal], true, false);
  const streamSignal = streamLinked.signal;
  resources.setAbortNotify((reason) => {
    attempt.abort(reason);
    streamLinked.trigger(reason);
  });
  let durationTimeout: Error | undefined;
  const expireDuration = () => {
    durationTimeout = new Error("Upstream stream exceeded its maximum duration");
    streamLinked.trigger(durationTimeout);
    attempt.abort(durationTimeout);
  };
  const cancelDuration =
    maxStreamDurationMs >= 5000
      ? state.deadlines.scheduleCoarse(maxStreamDurationMs, expireDuration)
      : state.deadlines.schedule(maxStreamDurationMs, expireDuration);

  let clientCancelled = false;
  let streamProbeDone = false;
  const streamContext: StreamResponse = {
    context,
    tracedUpstreamProtocol,
    streamSignal,
    get durationTimeout() {
      return durationTimeout;
    },
    settle(details) {
      if (details.allowAfterClientAbort) {
        pluginSignal.throwIfAborted();
        if (resources.serverInterrupted(true)) {
          throw resources.serverAdmissionError(resources.quotaLost(true));
        }
      } else {
        streamSignal.throwIfAborted();
      }
      return context.settle(details);
    },
    clientCancelled: () => clientCancelled || c.req.raw.signal.aborted,
    markProbeDone() {
      streamProbeDone = true;
    },
    confirmStreamProbe() {
      if (streamProbe && !streamProbeDone) {
        streamProbeDone = true;
        observeAttemptSuccess(latencyMs);
      }
    },
  };

  const releaseRequest = resources.handToStream();
  deps.metrics.activeStreams++;
  function finish() {
    deps.metrics.activeStreams--;
    cancelDuration();
    streamLinked.dispose();
    if (!streamProbeDone && streamProbe)
      deps.router.releaseProbe(candidate.channel.id, streamProbe);
    releaseRequest();
  }

  const stream = createStreamRelay(
    async (writer) => {
      const reader = resolvedUpstreamBody?.getReader();
      const chunkReader = reader
        ? createStreamChunkReader(
            reader,
            deps.config.streamIdleTimeoutMs ?? baseAttemptTimeoutMs,
            () => {
              if (!streamSignal.aborted)
                telemetry.recordAttemptFailure("upstream_stream_idle_timeout", "timeout");
              attempt.abort(new Error("Upstream stream exceeded its idle timeout"));
            },
            streamSignal,
          )
        : null;
      try {
        if (isConversation) {
          await relayConversationStream(
            streamContext,
            writer,
            chunkReader,
            reader,
            operation,
            wasmPrelude,
          );
        } else {
          await relayMediaStream(streamContext, writer, chunkReader);
        }
      } finally {
        chunkReader?.dispose();
        if (reader) {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      }
    },
    {
      signal: streamSignal,
      cancel() {
        clientCancelled = true;
        const reason = new Error("client_cancelled");
        streamLinked.trigger(reason);
        attempt.abort(reason);
      },
      fail: () => accounting.finalizeHold("unknown"),
      abortedFrame() {
        if (c.req.raw.signal.aborted) return undefined;
        if (pluginSignal.aborted) {
          telemetry.emitAccessLog(503, "plugin_revoked");
          return formatProtocolSseError(
            operation,
            503,
            "plugin_revoked",
            pluginSignal.reason.message,
            requestId,
          );
        }
        const quotaLost = resources.quotaLost(true);
        return formatProtocolSseError(
          operation,
          503,
          quotaLost ? "rate_limit_unavailable" : "stream_interrupted",
          quotaLost ? "Shared concurrency permit was revoked" : "Gateway interrupted the stream",
          requestId,
        );
      },
      finish,
      ...(telemetry.requestTrace && telemetry.trackFirstText
        ? {
            onEnqueued: telemetry.requestTrace.observeEnqueued,
            onFirstTextEnqueued: telemetry.requestTrace.markFirstTextEnqueued,
          }
        : {}),
    },
  );
  return new Response(stream, { status: 200, headers });
}
