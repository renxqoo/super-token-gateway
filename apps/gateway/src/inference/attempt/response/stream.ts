import {
  createProviderRelayStream,
  createProviderStream,
  createTerminalBuffer,
  estimateTokensFromPlaintext,
  formatProtocolSseError,
  UpstreamStreamError,
  type PreparedUpstreamRequest,
  type ProviderStream,
  type SSEEvent,
} from "@gateway/ai";
import {
  isConversationalOperation,
  ModelError,
  type Protocol,
  type Usage,
} from "@gateway/ai/values";
import type { FastUpstreamResult } from "@gateway/contracts";
import type { DispatchCandidate } from "../../../routing.ts";
import type { RequestAccounting } from "../../accounting.ts";
import type { AttemptResult, GatewayDeps, RequestContext } from "../../types.ts";

export type HandleStreamInput = {
  readonly deps: GatewayDeps;
  readonly ctx: RequestContext;
  readonly accounting: RequestAccounting;
  readonly candidate: DispatchCandidate;
  readonly prepared: PreparedUpstreamRequest;
  readonly fastResult: FastUpstreamResult;
  readonly upstreamStatus: number;
  readonly attemptStartedAtMs: number;
};

const EMPTY_BYTES = new Uint8Array(0);
const utf8Encoder = new TextEncoder();

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 0) return EMPTY_BYTES;
  if (chunks.length === 1) return chunks[0]!;
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  abortSignal?: AbortSignal,
) {
  if (abortSignal?.aborted) {
    return Promise.reject(new ModelError(499, "client_aborted", "Client disconnected"));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  return Promise.race([
    reader.read(),
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new ModelError(502, "stream_idle_timeout", "Upstream stream idle timeout")),
        idleTimeoutMs,
      );
      timer.unref();
      if (abortSignal) {
        onAbort = () => reject(new ModelError(499, "client_aborted", "Client disconnected"));
        abortSignal.addEventListener("abort", onAbort, { once: true });
      }
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
    if (abortSignal && onAbort) abortSignal.removeEventListener("abort", onAbort);
  });
}

function resolveStreamUsage(input: {
  providerStream: ProviderStream;
  estimatedInputTokens: number;
  completedCleanly: boolean;
  deliveredAnyContent: boolean;
}): Usage {
  const { providerStream, estimatedInputTokens, completedCleanly, deliveredAnyContent } = input;
  let evidenceUsage: Usage | undefined;
  let outputFloor = 0n;
  try {
    const evidence = providerStream.billingEvidence();
    evidenceUsage = evidence.usage;
    if (evidence.outputTokenFloor) outputFloor = BigInt(evidence.outputTokenFloor);
    if (
      completedCleanly &&
      evidence.finalOutputUsage &&
      evidenceUsage?.output_tokens !== undefined
    ) {
      return {
        ...evidenceUsage,
        input_tokens: evidenceUsage.input_tokens ?? String(Math.max(1, estimatedInputTokens)),
      };
    }
  } catch {
    evidenceUsage = undefined;
  }
  const targetStats = providerStream.targetOutput;
  const plaintextEstimate =
    targetStats.chunks > 0
      ? BigInt(estimateTokensFromPlaintext(targetStats.asciiChars, targetStats.nonAsciiChars))
      : 0n;
  const observedOut =
    evidenceUsage?.output_tokens !== undefined ? BigInt(evidenceUsage.output_tokens) : 0n;
  let finalOut = plaintextEstimate > observedOut ? plaintextEstimate : observedOut;
  if (outputFloor > finalOut) finalOut = outputFloor;
  if (deliveredAnyContent && finalOut === 0n) finalOut = 1n;
  return {
    ...evidenceUsage,
    input_tokens: evidenceUsage?.input_tokens ?? String(Math.max(1, estimatedInputTokens)),
    output_tokens: finalOut.toString(),
  };
}

function mapStreamRetryReason(error: unknown): {
  reason: "rate_limit" | "auth_error" | "upstream_5xx" | "stream_error";
  retryAfterMs?: number;
} {
  if (error instanceof UpstreamStreamError) {
    const rk = error.provider.retry_kind;
    if (rk === "rate_limit") {
      return {
        reason: "rate_limit",
        ...(error.provider.retry_after_ms !== undefined
          ? { retryAfterMs: error.provider.retry_after_ms }
          : {}),
      };
    }
    if (rk === "auth_error" || rk === "quota_depleted") return { reason: "auth_error" };
    return { reason: "upstream_5xx" };
  }
  return { reason: "stream_error" };
}

function baseStreamHeaders(
  ctx: RequestContext,
  candidate: DispatchCandidate,
): Record<string, string> {
  return {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    "x-request-id": ctx.requestId,
    "x-gateway-channel": candidate.route.channel.name,
  };
}

async function handleConversationStream(input: HandleStreamInput): Promise<AttemptResult> {
  const {
    deps,
    ctx,
    accounting,
    candidate,
    prepared,
    fastResult,
    upstreamStatus,
    attemptStartedAtMs,
  } = input;
  const { decoded } = ctx;
  const targetProtocol = decoded.operation as Protocol;
  const sourceProtocol = prepared.upstreamProtocol ?? targetProtocol;
  const includeChatUsage =
    targetProtocol === "chat" &&
    typeof decoded.clientBody.stream_options === "object" &&
    decoded.clientBody.stream_options !== null &&
    (decoded.clientBody.stream_options as Record<string, unknown>).include_usage === true;

  const decoder = prepared.streamFraming.createDecoder();
  const providerStream = createProviderStream({
    source: sourceProtocol,
    target: targetProtocol,
    usageDialect: prepared.usageDialect,
    model: candidate.model.publicId,
    overrides: prepared.mergedOverrides,
    upstreamStatus,
    eagerInputTools: prepared.eagerInputTools,
    responsesToolBindings: prepared.responsesToolBindings,
    thinkingDisplay: prepared.thinkingDisplay,
    includeChatUsage,
  });

  const headers = baseStreamHeaders(ctx, candidate);

  if (fastResult.fast) {
    try {
      const { events, error } = decoder.read(fastResult.body, true);
      if (error) throw error;
      const outChunks: Uint8Array[] = [];
      const terminalChunks = createTerminalBuffer();
      for (const event of events) {
        const frame = providerStream.consume(event, true);
        const hold = frame.terminal || providerStream.holdTerminal;
        for (const chunk of frame.chunks) {
          if (hold) terminalChunks.push(chunk);
          else outChunks.push(chunk);
        }
      }
      if (decoder.incomplete) {
        throw new ModelError(
          502,
          "stream_interrupted",
          "Upstream ended with incomplete stream frame",
        );
      }
      providerStream.assertComplete();
      const usage = resolveStreamUsage({
        providerStream,
        estimatedInputTokens: decoded.estimatedInputTokens,
        completedCleanly: true,
        deliveredAnyContent: providerStream.hasTargetOutput,
      });
      const finalized = providerStream.finalize(usage);
      terminalChunks.push(...finalized);
      for (const chunk of terminalChunks) outChunks.push(chunk);

      const latencyMs = performance.now() - attemptStartedAtMs;
      await accounting.settleSuccess({
        candidate,
        usage,
        latencyMs,
        ttftMs: latencyMs,
      });
      const outTokens = Number(usage.output_tokens ?? 0);
      deps.router.recordKeySuccess(candidate.channelKey.id);
      deps.router.recordChannelSuccess(candidate.route.channelId, latencyMs, outTokens, latencyMs);
      deps.metrics.recordTtft(latencyMs);

      return {
        kind: "response",
        response: new Response(concatChunks(outChunks) as BodyInit, { status: 200, headers }),
      };
    } catch (error) {
      const mapped = mapStreamRetryReason(error);
      return {
        kind: "retry",
        status: error instanceof ModelError ? error.status : 502,
        code: error instanceof ModelError ? error.code : "upstream_stream_error",
        message: error instanceof Error ? error.message : "Upstream stream error",
        reason: mapped.reason,
        retryAfterMs: mapped.retryAfterMs,
      };
    }
  }

  const upstreamBody = fastResult.response.body;
  if (!upstreamBody) {
    return {
      kind: "retry",
      status: 502,
      code: "empty_upstream_stream",
      message: "Upstream returned an empty stream body",
      reason: "stream_error",
    };
  }

  const reader = upstreamBody.getReader();
  const initialOutChunks: Uint8Array[] = [];
  const terminalChunks = createTerminalBuffer();
  let upstreamDone = false;
  let sawFirstByte = false;
  let ttftMs = 0;

  const consumeEvents = (events: readonly SSEEvent[], target: Uint8Array[]): void => {
    for (const event of events) {
      const frame = providerStream.consume(event, !sawFirstByte);
      if (
        !sawFirstByte &&
        (frame.hasTargetContent || frame.hasTargetText || frame.chunks.length > 0)
      ) {
        sawFirstByte = true;
        ttftMs = performance.now() - attemptStartedAtMs;
      }
      const hold = frame.terminal || providerStream.holdTerminal;
      for (const chunk of frame.chunks) {
        if (hold) terminalChunks.push(chunk);
        else target.push(chunk);
      }
    }
  };

  try {
    while (!sawFirstByte) {
      const readRes = await readChunkWithIdleTimeout(
        reader,
        deps.config.firstContentTimeoutMs,
        ctx.clientSignal,
      );
      if (readRes.done) {
        upstreamDone = true;
        const { events, error } = decoder.read(EMPTY_BYTES, true);
        if (error) throw error;
        consumeEvents(events, initialOutChunks);
        break;
      }
      const { events, error } = decoder.read(readRes.value, false);
      if (error) throw error;
      consumeEvents(events, initialOutChunks);
    }

    if (upstreamDone) {
      if (decoder.incomplete) {
        throw new ModelError(502, "stream_interrupted", "Upstream ended with incomplete frame");
      }
      providerStream.assertComplete();
      const usage = resolveStreamUsage({
        providerStream,
        estimatedInputTokens: decoded.estimatedInputTokens,
        completedCleanly: true,
        deliveredAnyContent: providerStream.hasTargetOutput || initialOutChunks.length > 0,
      });
      const finalized = providerStream.finalize(usage);
      terminalChunks.push(...finalized);
      for (const chunk of terminalChunks) initialOutChunks.push(chunk);
      reader.releaseLock();

      const latencyMs = performance.now() - attemptStartedAtMs;
      const effectiveTtft = ttftMs > 0 ? ttftMs : latencyMs;
      await accounting.settleSuccess({
        candidate,
        usage,
        latencyMs,
        ttftMs: effectiveTtft,
      });
      const outTokens = Number(usage.output_tokens ?? 0);
      deps.router.recordKeySuccess(candidate.channelKey.id);
      deps.router.recordChannelSuccess(
        candidate.route.channelId,
        effectiveTtft,
        outTokens,
        latencyMs,
      );
      deps.metrics.recordTtft(effectiveTtft);

      return {
        kind: "response",
        response: new Response(concatChunks(initialOutChunks) as BodyInit, {
          status: 200,
          headers,
        }),
      };
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    if (ctx.clientSignal.aborted) {
      await accounting.releaseOnFailure({
        candidate,
        latencyMs: performance.now() - decoded.startedAtMs,
        errorCode: "client_aborted",
      });
      return { kind: "response", response: new Response(null, { status: 499 }) };
    }
    const mapped = mapStreamRetryReason(error);
    return {
      kind: "retry",
      status: error instanceof ModelError ? error.status : 502,
      code: error instanceof ModelError ? error.code : "upstream_stream_error",
      message: error instanceof Error ? error.message : "Upstream stream failed before first byte",
      reason: mapped.reason,
      retryAfterMs: mapped.retryAfterMs,
    };
  }

  deps.metrics.incrementActiveStreams();
  deps.metrics.recordTtft(ttftMs);
  deps.router.recordKeySuccess(candidate.channelKey.id);

  let streamClosed = false;
  let completedCleanly = false;
  let deliveredBytes = initialOutChunks.length > 0;
  let finalizePromise: Promise<void> | null = null;

  const finalizeDetached = (): Promise<void> => {
    if (finalizePromise) return finalizePromise;
    streamClosed = true;
    const work = (async () => {
      try {
        await reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {}
        const latencyMs = performance.now() - attemptStartedAtMs;
        if (deliveredBytes || providerStream.hasTargetOutput) {
          const usage = resolveStreamUsage({
            providerStream,
            estimatedInputTokens: decoded.estimatedInputTokens,
            completedCleanly,
            deliveredAnyContent: true,
          });
          await accounting.settleSuccess({
            candidate,
            usage,
            latencyMs,
            ttftMs,
          });
          const outTokens = Number(usage.output_tokens ?? 0);
          deps.router.recordChannelSuccess(candidate.route.channelId, ttftMs, outTokens, latencyMs);
        } else {
          await accounting.releaseOnFailure({
            candidate,
            latencyMs,
            errorCode: "stream_no_output",
          });
        }
      } catch {
        await accounting
          .releaseOnFailure({
            candidate,
            latencyMs: performance.now() - attemptStartedAtMs,
            errorCode: "stream_settlement_failed",
          })
          .catch(() => undefined);
      } finally {
        deps.metrics.decrementActiveStreams();
      }
    })();
    finalizePromise = deps.lifecycle.track(work);
    return finalizePromise;
  };

  const onClientAbort = () => {
    void finalizeDetached();
  };
  if (ctx.clientSignal.aborted) {
    onClientAbort();
  } else {
    ctx.clientSignal.addEventListener("abort", onClientAbort, { once: true });
  }

  let initialFlushed = false;
  const readable = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (streamClosed) {
        try {
          controller.close();
        } catch {}
        return;
      }
      if (!initialFlushed) {
        initialFlushed = true;
        for (const chunk of initialOutChunks) {
          deliveredBytes = true;
          controller.enqueue(chunk);
        }
        initialOutChunks.length = 0;
        return;
      }
      try {
        while (!streamClosed) {
          const readRes = await readChunkWithIdleTimeout(reader, deps.config.streamIdleTimeoutMs);
          if (streamClosed) {
            try {
              controller.close();
            } catch {}
            return;
          }
          if (readRes.done) {
            const { events, error } = decoder.read(EMPTY_BYTES, true);
            if (error) throw error;
            const batch: Uint8Array[] = [];
            consumeEvents(events, batch);
            if (decoder.incomplete) {
              throw new ModelError(502, "stream_interrupted", "Upstream stream truncated");
            }
            providerStream.assertComplete();
            completedCleanly = true;
            const usage = resolveStreamUsage({
              providerStream,
              estimatedInputTokens: decoded.estimatedInputTokens,
              completedCleanly: true,
              deliveredAnyContent: true,
            });
            const finalized = providerStream.finalize(usage);
            terminalChunks.push(...finalized);
            ctx.clientSignal.removeEventListener("abort", onClientAbort);
            await finalizeDetached();
            for (const chunk of batch) controller.enqueue(chunk);
            for (const chunk of terminalChunks) controller.enqueue(chunk);
            try {
              controller.close();
            } catch {}
            return;
          }
          const { events, error } = decoder.read(readRes.value, false);
          if (error) throw error;
          const batch: Uint8Array[] = [];
          consumeEvents(events, batch);
          if (batch.length > 0) {
            deliveredBytes = true;
            for (const chunk of batch) controller.enqueue(chunk);
            return;
          }
        }
      } catch (error) {
        ctx.clientSignal.removeEventListener("abort", onClientAbort);
        const alreadyClosed = streamClosed;
        await finalizeDetached();
        if (!alreadyClosed) {
          try {
            controller.enqueue(
              formatProtocolSseError(
                decoded.operation,
                502,
                error instanceof ModelError ? error.code : "upstream_stream_error",
                error instanceof Error ? error.message : "Upstream stream error",
                ctx.requestId,
              ),
            );
            controller.close();
          } catch {}
        }
      }
    },
    cancel() {
      ctx.clientSignal.removeEventListener("abort", onClientAbort);
      void finalizeDetached();
    },
  });

  return {
    kind: "response",
    response: new Response(readable, { status: 200, headers }),
  };
}

async function handleRelayStream(input: HandleStreamInput): Promise<AttemptResult> {
  const {
    deps,
    ctx,
    accounting,
    candidate,
    prepared,
    fastResult,
    upstreamStatus,
    attemptStartedAtMs,
  } = input;
  const { decoded } = ctx;
  const decoder = prepared.streamFraming.createDecoder();
  const relay = createProviderRelayStream(
    decoded.operation,
    prepared.usageDialect,
    prepared.mergedOverrides,
    upstreamStatus,
  );
  const headers = baseStreamHeaders(ctx, candidate);

  const bytes = fastResult.fast
    ? fastResult.body
    : await (async () => {
        const reader = fastResult.response.body?.getReader();
        if (!reader) return EMPTY_BYTES;
        const parts: Uint8Array[] = [];
        try {
          for (;;) {
            const res = await readChunkWithIdleTimeout(reader, deps.config.streamIdleTimeoutMs);
            if (res.done) break;
            parts.push(res.value);
          }
        } finally {
          reader.releaseLock();
        }
        return concatChunks(parts);
      })();

  try {
    const { events, error } = decoder.read(bytes, true);
    if (error) throw error;
    const outChunks: Uint8Array[] = [];
    for (const event of events) {
      relay.observe(event);
      outChunks.push(event.wireBytes ?? utf8Encoder.encode(event.wire));
    }
    relay.assertComplete(decoder.incomplete);
    const usage: Usage = {
      ...relay.media.usage,
      input_tokens: relay.media.usage?.input_tokens ?? String(decoded.estimatedInputTokens),
      output_tokens:
        relay.media.usage?.output_tokens ??
        (relay.outputStats.chunks > 0
          ? String(
              estimateTokensFromPlaintext(
                relay.outputStats.asciiChars,
                relay.outputStats.nonAsciiChars,
              ),
            )
          : "0"),
      ...(relay.media.imageCount !== undefined && relay.media.usage?.images === undefined
        ? { images: String(relay.media.imageCount) }
        : {}),
    };
    const latencyMs = performance.now() - attemptStartedAtMs;
    await accounting.settleSuccess({ candidate, usage, latencyMs, ttftMs: latencyMs });
    deps.router.recordKeySuccess(candidate.channelKey.id);
    deps.router.recordChannelSuccess(candidate.route.channelId, latencyMs);
    return {
      kind: "response",
      response: new Response(concatChunks(outChunks) as BodyInit, { status: 200, headers }),
    };
  } catch (error) {
    const mapped = mapStreamRetryReason(error);
    return {
      kind: "retry",
      status: error instanceof ModelError ? error.status : 502,
      code: error instanceof ModelError ? error.code : "upstream_stream_error",
      message: error instanceof Error ? error.message : "Upstream media stream error",
      reason: mapped.reason,
      retryAfterMs: mapped.retryAfterMs,
    };
  }
}

export function handleStreamResponse(input: HandleStreamInput): Promise<AttemptResult> {
  if (isConversationalOperation(input.ctx.decoded.operation)) {
    return handleConversationStream(input);
  }
  return handleRelayStream(input);
}
