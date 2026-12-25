import {
  createGeminiJsonArrayStreamTransform,
  formatProtocolSseError,
  UpstreamStreamError,
  type createTerminalBuffer,
  type PreparedUpstreamRequest,
  type ProviderStream,
  type SSEEvent,
} from "@gateway/ai";
import { ModelError, type Operation, type Usage } from "@gateway/ai/values";
import { BillingError } from "@gateway/billing";
import type { InferenceLogAttempt } from "@gateway/db";
import type { DispatchCandidate } from "../../../routing.ts";
import type { RequestAccounting } from "../../accounting.ts";
import type { GatewayDeps, RecordRequestLogInput } from "../../types.ts";
import type { StreamReadGuard } from "./stream-idle-wheel.ts";
import type { StreamResponsePolicy } from "./stream-policy.ts";
import { EMPTY_BYTES, resolveStreamUsage } from "./stream-relay.ts";

export type ConversationReadableStreamInput = {
  readonly deps: GatewayDeps;
  readonly accounting: RequestAccounting;
  readonly candidate: DispatchCandidate;
  readonly primaryCandidate?: DispatchCandidate | undefined;
  readonly requestId: string;
  readonly organizationId: string;
  readonly operation: Operation;
  readonly estimatedInputTokens: number;
  readonly requestStartedAtMs: number;
  readonly attemptStartedAtMs: number;
  readonly ttftMs: number;
  readonly clientSignal: AbortSignal;
  readonly drainSignal: AbortSignal;
  readonly handoffStreamLifecycle: (done: Promise<void>) => void;
  readonly attempts?: InferenceLogAttempt[] | undefined;
  readonly recordRequestLog?: ((input: RecordRequestLogInput) => void) | undefined;
  readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly readGuard: StreamReadGuard;
  readonly decoder: ReturnType<PreparedUpstreamRequest["streamFraming"]["createDecoder"]>;
  readonly providerStream: ProviderStream;
  readonly policy: StreamResponsePolicy;
  readonly initialOutChunks: Uint8Array[];
  readonly terminalChunks: ReturnType<typeof createTerminalBuffer>;
  readonly responseId: { value: string | null };
  readonly headers: Record<string, string>;
  readonly geminiStreamJsonArray?: boolean | undefined;
};

type TerminalStreamError = {
  readonly httpStatus: number;
  readonly errorCode: string;
  readonly errorMessage: string;
};

function classifyMidStreamError(error: unknown): TerminalStreamError {
  const httpStatus =
    error instanceof BillingError
      ? error.httpStatus
      : error instanceof ModelError
        ? error.code === "stream_idle_timeout"
          ? 504
          : error.status
        : 502;
  const errorCode =
    error instanceof BillingError
      ? error.code
      : error instanceof UpstreamStreamError && typeof error.provider.code === "string"
        ? error.provider.code
        : error instanceof ModelError
          ? error.code
          : "upstream_stream_error";
  const errorMessage = error instanceof Error ? error.message : "Upstream stream error";
  return { httpStatus, errorCode, errorMessage };
}

export function createConversationReadableStream(input: ConversationReadableStreamInput): Response {
  const {
    deps,
    accounting,
    candidate,
    primaryCandidate,
    requestId,
    organizationId,
    operation,
    estimatedInputTokens,
    requestStartedAtMs,
    attemptStartedAtMs,
    ttftMs,
    clientSignal,
    drainSignal,
    handoffStreamLifecycle,
    attempts,
    recordRequestLog,
    reader,
    readGuard,
    decoder,
    providerStream,
    policy,
    initialOutChunks,
    terminalChunks,
    responseId,
    headers,
  } = input;

  const policyActive = policy.active;
  const reusableBatch: Uint8Array[] = [];

  deps.metrics.incrementActiveStreams();
  deps.metrics.recordTtft(ttftMs);
  deps.router.recordKeySuccess(candidate.channelKey.id);

  let resolveStreamLifetime!: () => void;
  const streamLifetime = new Promise<void>((resolve) => {
    resolveStreamLifetime = resolve;
  });
  handoffStreamLifecycle(streamLifetime);

  let streamClosed = false;
  let controllerClosed = false;
  let drainErrorEmitted = false;
  let completedCleanly = false;
  let abortedByClient = false;
  let deliveredBytes = initialOutChunks.length > 0;
  let settlementError: unknown = null;
  let finalizePromise: Promise<void> | null = null;
  let initialFlushed = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

  const consumeEventsSync = (events: readonly SSEEvent[], target: Uint8Array[]): void => {
    for (let i = 0; i < events.length; i++) {
      const frame = providerStream.consume(events[i]!, false);
      const hold = frame.terminal || providerStream.holdTerminal;
      const chunks = frame.chunks;
      for (let j = 0; j < chunks.length; j++) {
        const chunk = chunks[j]!;
        if (hold) terminalChunks.push(chunk);
        else target.push(chunk);
      }
    }
  };

  const consumeEventsAsync = async (
    events: readonly SSEEvent[],
    target: Uint8Array[],
  ): Promise<void> => {
    for (let i = 0; i < events.length; i++) {
      const frame = providerStream.consume(events[i]!, false);
      const hold = frame.terminal || providerStream.holdTerminal;
      const chunks = frame.chunks;
      for (let j = 0; j < chunks.length; j++) {
        const chunk = chunks[j]!;
        if (hold) {
          terminalChunks.push(chunk);
        } else {
          const processed = await policy.consumeChunk(chunk, false);
          for (let k = 0; k < processed.length; k++) {
            target.push(processed[k]!);
          }
        }
      }
    }
  };

  const closeController = (): void => {
    if (controllerClosed || !streamController) return;
    controllerClosed = true;
    try {
      streamController.close();
    } catch {}
  };

  const emitDrainErrorFrame = (): void => {
    if (drainErrorEmitted || controllerClosed || clientSignal.aborted || !streamController) {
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
          operation,
          503,
          "gateway_draining",
          "Gateway is shutting down",
          requestId,
        ),
      );
    } catch {}
  };

  const onClientAbort = () => {
    abortedByClient = true;
    closeController();
    void finalizeDetached();
  };
  const onDrainAbort = () => {
    void (async () => {
      emitDrainErrorFrame();
      await finalizeDetached({
        httpStatus: 503,
        errorCode: "gateway_draining",
        errorMessage: "Gateway is shutting down",
      });
      closeController();
    })();
  };

  const finalizeDetached = (terminalError?: TerminalStreamError): Promise<void> => {
    if (finalizePromise) return finalizePromise;
    streamClosed = true;
    const work = (async () => {
      let settledUsage: Usage | null = null;
      const effectiveError: TerminalStreamError | null =
        terminalError ??
        (!completedCleanly && abortedByClient
          ? {
              httpStatus: 499,
              errorCode: "client_aborted",
              errorMessage: "Client disconnected mid-stream",
            }
          : !completedCleanly && drainSignal.aborted
            ? {
                httpStatus: 503,
                errorCode: "gateway_draining",
                errorMessage: "Gateway is shutting down",
              }
            : null);
      try {
        readGuard.dispose();
        await reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {}
        if (policyActive) {
          await policy.cancelPending().catch(() => undefined);
        }
        const latencyMs = performance.now() - attemptStartedAtMs;
        if (deliveredBytes || providerStream.hasTargetOutput) {
          const usage = resolveStreamUsage({
            providerStream,
            estimatedInputTokens,
            completedCleanly,
            deliveredAnyContent: providerStream.hasTargetOutput,
          });
          settledUsage = usage;
          const settled = await accounting.settleSuccess({
            candidate,
            primaryCandidate,
            usage,
            latencyMs,
            ttftMs,
            responseId: responseId.value,
            ...(effectiveError ? { errorCode: effectiveError.errorCode } : {}),
          });
          const outTokens = Number(usage.output_tokens ?? 0);
          if (!effectiveError || effectiveError.httpStatus < 500) {
            deps.router.recordChannelSuccess(
              candidate.route.channelId,
              ttftMs,
              outTokens,
              latencyMs,
            );
          } else if (effectiveError.errorCode !== "gateway_draining") {
            deps.router.recordChannelFailure(candidate.route.channelId);
          }
          const finalStatus = effectiveError ? effectiveError.httpStatus : 200;
          attempts?.push({
            channel_id: candidate.route.channelId,
            channel_key_hint: candidate.channelKey.secretHint,
            upstream_model: candidate.route.upstreamModelId,
            status: finalStatus,
            latency_ms: Math.max(0, Math.trunc(latencyMs)),
            ttft_ms: Math.max(0, Math.trunc(ttftMs)),
            retry_kind: null,
            error_code: effectiveError ? effectiveError.errorCode : null,
          });
          recordRequestLog?.({
            chargeId: settled.result.chargeId,
            channelId: candidate.route.channelId,
            modelPublicId: candidate.model.publicId,
            httpStatus: finalStatus,
            durationMs: performance.now() - requestStartedAtMs,
            ttftMs,
            ...(effectiveError
              ? {
                  errorCode: effectiveError.errorCode,
                  errorMessage: effectiveError.errorMessage,
                }
              : {}),
            responseId: responseId.value,
          });
        } else {
          const noOutputStatus = effectiveError ? effectiveError.httpStatus : 502;
          const noOutputCode = effectiveError ? effectiveError.errorCode : "stream_no_output";
          const noOutputMessage = effectiveError
            ? effectiveError.errorMessage
            : "Stream terminated without output";
          await accounting.releaseOnFailure({
            candidate,
            latencyMs,
            errorCode: noOutputCode,
          });
          attempts?.push({
            channel_id: candidate.route.channelId,
            channel_key_hint: candidate.channelKey.secretHint,
            upstream_model: candidate.route.upstreamModelId,
            status: noOutputStatus,
            latency_ms: Math.max(0, Math.trunc(latencyMs)),
            ttft_ms: Math.max(0, Math.trunc(ttftMs)),
            retry_kind: null,
            error_code: noOutputCode,
          });
          recordRequestLog?.({
            channelId: candidate.route.channelId,
            modelPublicId: candidate.model.publicId,
            httpStatus: noOutputStatus,
            durationMs: performance.now() - requestStartedAtMs,
            ttftMs,
            errorCode: noOutputCode,
            errorMessage: noOutputMessage,
            responseId: responseId.value,
          });
        }
      } catch (error) {
        settlementError = error;
        let failedCostAtoms = 0n;
        if (settledUsage) {
          try {
            failedCostAtoms = accounting.estimateCustomerCostAtoms(candidate, settledUsage);
          } catch {
            failedCostAtoms = 0n;
          }
        }
        console.error(
          JSON.stringify({
            service: "gateway",
            event: "stream_settlement_failed",
            requestId,
            organizationId,
            customerCostAtoms: failedCostAtoms.toString(),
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
        recordRequestLog?.({
          channelId: candidate.route.channelId,
          modelPublicId: candidate.model.publicId,
          httpStatus: error instanceof BillingError ? error.httpStatus : 503,
          durationMs: performance.now() - requestStartedAtMs,
          ttftMs,
          errorCode: error instanceof BillingError ? error.code : "stream_settlement_failed",
          errorMessage: error instanceof Error ? error.message : "Stream settlement failed",
          responseId: responseId.value,
        });
      } finally {
        readGuard.dispose();
        clientSignal.removeEventListener("abort", onClientAbort);
        drainSignal.removeEventListener("abort", onDrainAbort);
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
        readGuard.pause();
        return;
      }
      try {
        while (!streamClosed && !controllerClosed) {
          const readRes = await readGuard.read(deps.config.streamIdleTimeoutMs);
          if (streamClosed || controllerClosed) {
            await finalizeDetached();
            closeController();
            return;
          }
          if (readRes.done) {
            readGuard.dispose();
            const { events, error } = decoder.read(EMPTY_BYTES, true);
            if (error) throw error;
            reusableBatch.length = 0;
            if (policyActive) {
              await consumeEventsAsync(events, reusableBatch);
            } else {
              consumeEventsSync(events, reusableBatch);
            }
            if (decoder.incomplete) {
              throw new ModelError(502, "stream_interrupted", "Upstream stream truncated");
            }
            providerStream.assertComplete();
            const usage = resolveStreamUsage({
              providerStream,
              estimatedInputTokens,
              completedCleanly: true,
              deliveredAnyContent: true,
            });
            const finalized = providerStream.finalize(usage);
            terminalChunks.push(...finalized);
            let finalOut: Iterable<Uint8Array>;
            if (policyActive) {
              const collected: Uint8Array[] = [];
              for (const chunk of terminalChunks) {
                for (const processed of await policy.consumeChunk(chunk, true)) {
                  collected.push(processed);
                }
              }
              for (const flushed of await policy.finalize(clientSignal)) {
                collected.push(flushed);
              }
              finalOut = collected;
            } else {
              finalOut = terminalChunks;
            }
            completedCleanly = true;
            if (streamClosed || controllerClosed || drainErrorEmitted) {
              await finalizeDetached();
              closeController();
              return;
            }
            clientSignal.removeEventListener("abort", onClientAbort);
            drainSignal.removeEventListener("abort", onDrainAbort);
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
                formatProtocolSseError(operation, errStatus, errCode, errMsg, requestId),
              );
              closeController();
              return;
            }
            for (let i = 0; i < reusableBatch.length; i++) controller.enqueue(reusableBatch[i]!);
            reusableBatch.length = 0;
            for (const chunk of finalOut) controller.enqueue(chunk);
            closeController();
            return;
          }
          const { events, error } = decoder.read(readRes.value, false);
          if (error) throw error;
          reusableBatch.length = 0;
          if (policyActive) {
            await consumeEventsAsync(events, reusableBatch);
          } else {
            consumeEventsSync(events, reusableBatch);
          }
          if (streamClosed || controllerClosed) {
            await finalizeDetached();
            closeController();
            return;
          }
          if (reusableBatch.length > 0) {
            deliveredBytes = true;
            for (let i = 0; i < reusableBatch.length; i++) controller.enqueue(reusableBatch[i]!);
            reusableBatch.length = 0;
            readGuard.pause();
            return;
          }
        }
      } catch (error) {
        readGuard.dispose();
        clientSignal.removeEventListener("abort", onClientAbort);
        drainSignal.removeEventListener("abort", onDrainAbort);
        if (drainSignal.aborted && !clientSignal.aborted) {
          emitDrainErrorFrame();
          await finalizeDetached({
            httpStatus: 503,
            errorCode: "gateway_draining",
            errorMessage: "Gateway is shutting down",
          });
          closeController();
          return;
        }
        const alreadyClosed = streamClosed || controllerClosed || drainErrorEmitted;
        const terminalError = classifyMidStreamError(error);
        await finalizeDetached(terminalError);
        if (!alreadyClosed && !clientSignal.aborted) {
          try {
            controller.enqueue(
              formatProtocolSseError(
                operation,
                terminalError.httpStatus,
                terminalError.errorCode,
                terminalError.errorMessage,
                requestId,
              ),
            );
          } catch {}
          closeController();
        }
      }
    },
    cancel() {
      if (!completedCleanly && !drainSignal.aborted) {
        abortedByClient = true;
      }
      controllerClosed = true;
      clientSignal.removeEventListener("abort", onClientAbort);
      drainSignal.removeEventListener("abort", onDrainAbort);
      void finalizeDetached();
    },
  });

  if (clientSignal.aborted) {
    onClientAbort();
  } else {
    clientSignal.addEventListener("abort", onClientAbort, { once: true });
  }
  if (drainSignal.aborted) {
    onDrainAbort();
  } else {
    drainSignal.addEventListener("abort", onDrainAbort, { once: true });
  }

  const bodyStream = input.geminiStreamJsonArray
    ? readable.pipeThrough(createGeminiJsonArrayStreamTransform())
    : readable;
  return new Response(bodyStream, { status: 200, headers });
}
