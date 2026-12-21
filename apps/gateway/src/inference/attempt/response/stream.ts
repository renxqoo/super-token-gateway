import {
  createProviderStream,
  createTerminalBuffer,
  estimateTokensFromPlaintext,
  formatProtocolSseError,
  UpstreamStreamError,
  type ProviderStream,
  type SSEEvent,
} from "@gateway/ai";
import {
  isConversationalOperation,
  ModelError,
  type Protocol,
  type Usage,
} from "@gateway/ai/values";
import { BillingError } from "@gateway/billing";
import type { AttemptResult } from "../../types.ts";
import { createStreamResponsePolicy, PolicyBlockError } from "./stream-policy.ts";
import {
  baseStreamHeaders,
  buildBlockedPolicyResponse,
  concatChunks,
  EMPTY_BYTES,
  handlePreFirstByteError,
  handleRelayStream,
  readChunkWithIdleTimeout,
  type HandleStreamInput,
} from "./stream-relay.ts";

export type { HandleStreamInput } from "./stream-relay.ts";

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
  const policy = createStreamResponsePolicy({
    protocol: targetProtocol,
    piiGuard: deps.piiGuard,
    piiMode: deps.config.piiGuardMode,
    moderationWebhook: deps.moderationWebhook,
    requestId: ctx.requestId,
    organizationId: ctx.apiKey.organizationId,
    modelPublicId: candidate.model.publicId,
    chatReasoningPath: prepared.mergedOverrides.chatReasoningPath,
    maxBufferBytes: deps.config.maxBodyBytes,
  });

  const headers = baseStreamHeaders(ctx, candidate);

  if (fastResult.fast) {
    try {
      const { events, error } = decoder.read(fastResult.body, true);
      if (error) throw error;
      const outChunks: Uint8Array[] = [];
      const terminalChunks = createTerminalBuffer();
      let policyError: PolicyBlockError | null = null;
      for (const event of events) {
        const frame = providerStream.consume(event, true);
        const hold = frame.terminal || providerStream.holdTerminal;
        for (const chunk of frame.chunks) {
          if (hold) terminalChunks.push(chunk);
          else if (!policyError) {
            try {
              for (const processed of await policy.consumeChunk(chunk, false)) {
                outChunks.push(processed);
              }
            } catch (err) {
              if (err instanceof PolicyBlockError) policyError = err;
              else throw err;
            }
          }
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
      if (!policyError) {
        try {
          const finalized = providerStream.finalize(usage);
          terminalChunks.push(...finalized);
          for (const chunk of terminalChunks) {
            for (const processed of await policy.consumeChunk(chunk, true)) {
              outChunks.push(processed);
            }
          }
          for (const flushed of await policy.finalize(ctx.clientSignal)) {
            outChunks.push(flushed);
          }
        } catch (err) {
          if (err instanceof PolicyBlockError) policyError = err;
          else throw err;
        }
      }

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

      if (policyError) {
        return buildBlockedPolicyResponse(ctx, candidate, policyError);
      }
      return {
        kind: "response",
        response: new Response(concatChunks(outChunks) as BodyInit, { status: 200, headers }),
      };
    } catch (error) {
      return handlePreFirstByteError({
        error,
        ctx,
        accounting,
        candidate,
        attemptStartedAtMs,
        fallbackMessage: "Upstream stream error",
      });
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

  const consumeEvents = async (
    events: readonly SSEEvent[],
    target: Uint8Array[],
  ): Promise<void> => {
    for (const event of events) {
      const frame = providerStream.consume(event, !sawFirstByte);
      const hold = frame.terminal || providerStream.holdTerminal;
      let produced = false;
      for (const chunk of frame.chunks) {
        if (hold) {
          terminalChunks.push(chunk);
        } else {
          const processed = await policy.consumeChunk(chunk, false);
          for (const outChunk of processed) {
            target.push(outChunk);
            produced = true;
          }
        }
      }
      if (
        !sawFirstByte &&
        (produced ||
          (!policy.active &&
            (frame.hasTargetContent || frame.hasTargetText || frame.chunks.length > 0)))
      ) {
        sawFirstByte = true;
        ttftMs = performance.now() - attemptStartedAtMs;
      }
    }
  };

  try {
    while (!sawFirstByte) {
      const readRes = await readChunkWithIdleTimeout(
        reader,
        deps.config.firstContentTimeoutMs,
        ctx.clientSignal,
        ctx.drainSignal,
      );
      if (readRes.done) {
        upstreamDone = true;
        const { events, error } = decoder.read(EMPTY_BYTES, true);
        if (error) throw error;
        await consumeEvents(events, initialOutChunks);
        break;
      }
      const { events, error } = decoder.read(readRes.value, false);
      if (error) throw error;
      await consumeEvents(events, initialOutChunks);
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
        deliveredAnyContent:
          providerStream.hasTargetOutput || initialOutChunks.length > 0 || policy.hasPending,
      });
      let policyError: PolicyBlockError | null = null;
      try {
        const finalized = providerStream.finalize(usage);
        terminalChunks.push(...finalized);
        for (const chunk of terminalChunks) {
          for (const processed of await policy.consumeChunk(chunk, true)) {
            initialOutChunks.push(processed);
          }
        }
        for (const flushed of await policy.finalize(ctx.clientSignal)) {
          initialOutChunks.push(flushed);
        }
      } catch (err) {
        if (err instanceof PolicyBlockError) policyError = err;
        else throw err;
      }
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

      if (policyError) {
        return buildBlockedPolicyResponse(ctx, candidate, policyError);
      }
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
    try {
      reader.releaseLock();
    } catch {}
    await policy.cancelPending().catch(() => undefined);
    if (error instanceof PolicyBlockError && !accounting.isFinalized) {
      const latencyMs = performance.now() - attemptStartedAtMs;
      const usage = resolveStreamUsage({
        providerStream,
        estimatedInputTokens: decoded.estimatedInputTokens,
        completedCleanly: false,
        deliveredAnyContent: true,
      });
      await accounting.settleSuccess({
        candidate,
        usage,
        latencyMs,
        ttftMs: ttftMs > 0 ? ttftMs : latencyMs,
      });
      deps.router.recordKeySuccess(candidate.channelKey.id);
      return buildBlockedPolicyResponse(ctx, candidate, error);
    }
    return handlePreFirstByteError({
      error,
      ctx,
      accounting,
      candidate,
      attemptStartedAtMs,
      fallbackMessage: "Upstream stream failed before first byte",
    });
  }

  deps.metrics.incrementActiveStreams();
  deps.metrics.recordTtft(ttftMs);
  deps.router.recordKeySuccess(candidate.channelKey.id);

  let resolveStreamLifetime!: () => void;
  const streamLifetime = new Promise<void>((resolve) => {
    resolveStreamLifetime = resolve;
  });
  ctx.handoffStreamLifecycle(streamLifetime);

  let streamClosed = false;
  let controllerClosed = false;
  let drainErrorEmitted = false;
  let completedCleanly = false;
  let deliveredBytes = initialOutChunks.length > 0;
  let settlementError: unknown = null;
  let finalizePromise: Promise<void> | null = null;
  let initialFlushed = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

  const closeController = (): void => {
    if (controllerClosed || !streamController) return;
    controllerClosed = true;
    try {
      streamController.close();
    } catch {}
  };

  const emitDrainErrorFrame = (): void => {
    if (drainErrorEmitted || controllerClosed || ctx.clientSignal.aborted || !streamController) {
      return;
    }
    drainErrorEmitted = true;
    try {
      if (!initialFlushed) {
        initialFlushed = true;
        for (const chunk of initialOutChunks) {
          deliveredBytes = true;
          streamController.enqueue(chunk);
        }
        initialOutChunks.length = 0;
      }
      streamController.enqueue(
        formatProtocolSseError(
          decoded.operation,
          503,
          "gateway_draining",
          "Gateway is shutting down",
          ctx.requestId,
        ),
      );
    } catch {}
  };

  const onClientAbort = () => {
    closeController();
    void finalizeDetached();
  };
  const onDrainAbort = () => {
    void (async () => {
      emitDrainErrorFrame();
      await finalizeDetached();
      closeController();
    })();
  };

  const finalizeDetached = (): Promise<void> => {
    if (finalizePromise) return finalizePromise;
    streamClosed = true;
    const work = (async () => {
      let pendingCostAtoms = 0n;
      try {
        await reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {}
        await policy.cancelPending().catch(() => undefined);
        const latencyMs = performance.now() - attemptStartedAtMs;
        if (deliveredBytes || providerStream.hasTargetOutput) {
          const usage = resolveStreamUsage({
            providerStream,
            estimatedInputTokens: decoded.estimatedInputTokens,
            completedCleanly,
            deliveredAnyContent: true,
          });
          pendingCostAtoms = accounting.estimateCustomerCostAtoms(candidate, usage);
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
      } catch (error) {
        settlementError = error;
        console.error(
          JSON.stringify({
            service: "gateway",
            event: "stream_settlement_failed",
            requestId: ctx.requestId,
            organizationId: ctx.apiKey.organizationId,
            customerCostAtoms: pendingCostAtoms.toString(),
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        if (!accounting.isFinalized) {
          await accounting
            .releaseOnFailure({
              candidate,
              latencyMs: performance.now() - attemptStartedAtMs,
              errorCode: "stream_settlement_failed",
            })
            .catch(() => undefined);
        }
      } finally {
        ctx.clientSignal.removeEventListener("abort", onClientAbort);
        ctx.drainSignal.removeEventListener("abort", onDrainAbort);
        deps.metrics.decrementActiveStreams();
        resolveStreamLifetime();
      }
    })();
    finalizePromise = work;
    return finalizePromise;
  };

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
    async pull(controller) {
      if (streamClosed || controllerClosed) {
        await finalizeDetached();
        closeController();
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
        while (!streamClosed && !controllerClosed) {
          const readRes = await readChunkWithIdleTimeout(
            reader,
            deps.config.streamIdleTimeoutMs,
            ctx.clientSignal,
            ctx.drainSignal,
          );
          if (streamClosed || controllerClosed) {
            await finalizeDetached();
            closeController();
            return;
          }
          if (readRes.done) {
            const { events, error } = decoder.read(EMPTY_BYTES, true);
            if (error) throw error;
            const batch: Uint8Array[] = [];
            await consumeEvents(events, batch);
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
            const finalOut: Uint8Array[] = [];
            for (const chunk of terminalChunks) {
              for (const processed of await policy.consumeChunk(chunk, true)) {
                finalOut.push(processed);
              }
            }
            for (const flushed of await policy.finalize(ctx.clientSignal)) {
              finalOut.push(flushed);
            }
            if (streamClosed || controllerClosed || drainErrorEmitted) {
              await finalizeDetached();
              closeController();
              return;
            }
            ctx.clientSignal.removeEventListener("abort", onClientAbort);
            ctx.drainSignal.removeEventListener("abort", onDrainAbort);
            await finalizeDetached();
            if (controllerClosed) return;
            if (settlementError) {
              const errStatus =
                settlementError instanceof BillingError ? settlementError.httpStatus : 503;
              const errCode =
                settlementError instanceof BillingError
                  ? settlementError.code
                  : "settlement_failed";
              const errMsg =
                settlementError instanceof Error ? settlementError.message : "Settlement failed";
              controller.enqueue(
                formatProtocolSseError(
                  decoded.operation,
                  errStatus,
                  errCode,
                  errMsg,
                  ctx.requestId,
                ),
              );
              closeController();
              return;
            }
            for (const chunk of batch) controller.enqueue(chunk);
            for (const chunk of finalOut) controller.enqueue(chunk);
            closeController();
            return;
          }
          const { events, error } = decoder.read(readRes.value, false);
          if (error) throw error;
          const batch: Uint8Array[] = [];
          await consumeEvents(events, batch);
          if (streamClosed || controllerClosed) {
            await finalizeDetached();
            closeController();
            return;
          }
          if (batch.length > 0) {
            deliveredBytes = true;
            for (const chunk of batch) controller.enqueue(chunk);
            return;
          }
        }
      } catch (error) {
        ctx.clientSignal.removeEventListener("abort", onClientAbort);
        ctx.drainSignal.removeEventListener("abort", onDrainAbort);
        if (ctx.drainSignal.aborted && !ctx.clientSignal.aborted) {
          emitDrainErrorFrame();
          await finalizeDetached();
          closeController();
          return;
        }
        const alreadyClosed = streamClosed || controllerClosed || drainErrorEmitted;
        await finalizeDetached();
        if (!alreadyClosed && !ctx.clientSignal.aborted) {
          const errStatus =
            error instanceof BillingError
              ? error.httpStatus
              : error instanceof ModelError
                ? error.status
                : 502;
          const errCode =
            error instanceof BillingError
              ? error.code
              : error instanceof UpstreamStreamError && typeof error.provider.code === "string"
                ? error.provider.code
                : error instanceof ModelError
                  ? error.code
                  : "upstream_stream_error";
          try {
            controller.enqueue(
              formatProtocolSseError(
                decoded.operation,
                errStatus,
                errCode,
                error instanceof Error ? error.message : "Upstream stream error",
                ctx.requestId,
              ),
            );
          } catch {}
          closeController();
        }
      }
    },
    cancel() {
      controllerClosed = true;
      ctx.clientSignal.removeEventListener("abort", onClientAbort);
      ctx.drainSignal.removeEventListener("abort", onDrainAbort);
      void finalizeDetached();
    },
  });

  if (ctx.clientSignal.aborted) {
    onClientAbort();
  } else {
    ctx.clientSignal.addEventListener("abort", onClientAbort, { once: true });
  }
  if (ctx.drainSignal.aborted) {
    onDrainAbort();
  } else {
    ctx.drainSignal.addEventListener("abort", onDrainAbort, { once: true });
  }

  return {
    kind: "response",
    response: new Response(readable, { status: 200, headers }),
  };
}

export function handleStreamResponse(input: HandleStreamInput): Promise<AttemptResult> {
  if (isConversationalOperation(input.ctx.decoded.operation)) {
    return handleConversationStream(input);
  }
  return handleRelayStream(input);
}
