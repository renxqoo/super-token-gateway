import {
  createProviderStream,
  createTerminalBuffer,
  encodeGeminiJsonArrayStream,
  type PreparedUpstreamRequest,
  type ProviderStream,
  type SSEEvent,
} from "@gateway/ai";
import { isConversationalOperation, ModelError, type Protocol } from "@gateway/ai/values";
import type { AttemptResult } from "../../types.ts";
import { createStreamReadGuard } from "./stream-idle-wheel.ts";
import { createStreamResponsePolicy, PolicyBlockError } from "./stream-policy.ts";
import { createConversationReadableStream } from "./stream-readable.ts";
import {
  baseStreamHeaders,
  buildBlockedPolicyResponse,
  concatChunks,
  EMPTY_BYTES,
  extractStreamResponseId,
  handlePreFirstByteError,
  handleRelayStream,
  resolveStreamUsage,
  type HandleStreamInput,
} from "./stream-relay.ts";

export type { HandleStreamInput } from "./stream-relay.ts";

function openConversationProviderStream(input: {
  sourceProtocol: Protocol;
  targetProtocol: Protocol;
  usageDialect: PreparedUpstreamRequest["usageDialect"];
  modelPublicId: string;
  overrides: PreparedUpstreamRequest["mergedOverrides"];
  upstreamStatus: number;
  eagerInputTools: PreparedUpstreamRequest["eagerInputTools"];
  responsesToolBindings: PreparedUpstreamRequest["responsesToolBindings"];
  thinkingDisplay: PreparedUpstreamRequest["thinkingDisplay"];
  includeChatUsage: boolean;
  estimatedInputTokens: number;
}): {
  providerStream: ProviderStream;
  responseId: { value: string | null };
} {
  const responseId = { value: null as string | null };
  const streamOptions: Parameters<typeof createProviderStream>[0] = {
    source: input.sourceProtocol,
    target: input.targetProtocol,
    usageDialect: input.usageDialect,
    model: input.modelPublicId,
    overrides: input.overrides,
    upstreamStatus: input.upstreamStatus,
    eagerInputTools: input.eagerInputTools,
    responsesToolBindings: input.responsesToolBindings,
    thinkingDisplay: input.thinkingDisplay,
    includeChatUsage: input.includeChatUsage,
    estimatedInputTokens: input.estimatedInputTokens,
    observeResponse: (body) => {
      if (responseId.value === null) {
        const extracted = extractStreamResponseId(body);
        if (extracted !== null) {
          responseId.value = extracted;
          delete streamOptions.observeResponse;
        }
      }
    },
  };
  return {
    providerStream: createProviderStream(streamOptions),
    responseId,
  };
}

function readIncludeChatUsage(
  targetProtocol: Protocol,
  clientBody: Record<string, unknown>,
): boolean {
  return (
    targetProtocol === "chat" &&
    typeof clientBody.stream_options === "object" &&
    clientBody.stream_options !== null &&
    (clientBody.stream_options as Record<string, unknown>).include_usage === true
  );
}

async function handleConversationStream(input: HandleStreamInput): Promise<AttemptResult> {
  const {
    deps,
    ctx,
    accounting,
    candidate,
    primaryCandidate,
    prepared,
    fastResult,
    upstreamStatus,
    attemptStartedAtMs,
    abortUpstream,
  } = input;
  const { decoded } = ctx;
  const targetProtocol = decoded.operation as Protocol;
  const sourceProtocol = prepared.upstreamProtocol ?? targetProtocol;
  const includeChatUsage = readIncludeChatUsage(targetProtocol, decoded.clientBody);
  const estimatedInputTokens = decoded.estimatedInputTokens;
  const requestStartedAtMs = decoded.startedAtMs;

  const decoder = prepared.streamFraming.createDecoder();
  const { providerStream, responseId } = openConversationProviderStream({
    sourceProtocol,
    targetProtocol,
    usageDialect: prepared.usageDialect,
    modelPublicId: candidate.model.publicId,
    overrides: prepared.mergedOverrides,
    upstreamStatus,
    eagerInputTools: prepared.eagerInputTools,
    responsesToolBindings: prepared.responsesToolBindings,
    thinkingDisplay: prepared.thinkingDisplay,
    includeChatUsage,
    estimatedInputTokens,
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
  const policyActive = policy.active;
  const headers = baseStreamHeaders(ctx, candidate);

  if (fastResult.fast) {
    try {
      const { events, error } = decoder.read(fastResult.body, true);
      if (error) throw error;
      const outChunks: Uint8Array[] = [];
      const terminalChunks = createTerminalBuffer();
      let policyError: PolicyBlockError | null = null;
      for (let i = 0; i < events.length; i++) {
        const frame = providerStream.consume(events[i]!, true);
        const hold = frame.terminal || providerStream.holdTerminal;
        const chunks = frame.chunks;
        for (let j = 0; j < chunks.length; j++) {
          const chunk = chunks[j]!;
          if (hold) terminalChunks.push(chunk);
          else if (!policyActive) {
            outChunks.push(chunk);
          } else if (!policyError) {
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
        estimatedInputTokens,
        completedCleanly: true,
        deliveredAnyContent: providerStream.hasTargetOutput,
      });
      if (!policyError) {
        try {
          const finalized = providerStream.finalize(usage);
          terminalChunks.push(...finalized);
          if (!policyActive) {
            for (const chunk of terminalChunks) outChunks.push(chunk);
          } else {
            for (const chunk of terminalChunks) {
              for (const processed of await policy.consumeChunk(chunk, true)) {
                outChunks.push(processed);
              }
            }
            for (const flushed of await policy.finalize(ctx.clientSignal)) {
              outChunks.push(flushed);
            }
          }
        } catch (err) {
          if (err instanceof PolicyBlockError) policyError = err;
          else throw err;
        }
      }

      const latencyMs = performance.now() - attemptStartedAtMs;
      const settled = await accounting.settleSuccess({
        candidate,
        primaryCandidate,
        usage,
        latencyMs,
        ttftMs: latencyMs,
        responseId: responseId.value,
        ...(policyError ? { errorCode: policyError.code } : {}),
      });
      const outTokens = Number(usage.output_tokens ?? 0);
      deps.router.recordKeySuccess(candidate.channelKey.id);
      deps.router.recordChannelSuccess(candidate.route.channelId, latencyMs, outTokens, latencyMs);
      deps.metrics.recordTtft(latencyMs);

      const finalStatus = policyError ? policyError.status : 200;
      ctx.attempts?.push({
        channel_id: candidate.route.channelId,
        channel_key_hint: candidate.channelKey.secretHint,
        upstream_model: candidate.route.upstreamModelId,
        status: finalStatus,
        latency_ms: Math.max(0, Math.trunc(latencyMs)),
        ttft_ms: Math.max(0, Math.trunc(latencyMs)),
        retry_kind: null,
        error_code: policyError ? policyError.code : null,
      });
      ctx.recordRequestLog?.({
        chargeId: settled.result.chargeId,
        channelId: candidate.route.channelId,
        modelPublicId: candidate.model.publicId,
        httpStatus: finalStatus,
        durationMs: performance.now() - requestStartedAtMs,
        ttftMs: latencyMs,
        errorCode: policyError ? policyError.code : null,
        errorMessage: policyError ? policyError.message : null,
        responseId: responseId.value,
      });

      if (policyError) {
        return buildBlockedPolicyResponse(ctx, candidate, policyError);
      }
      const fastBody = decoded.geminiStreamJsonArray
        ? encodeGeminiJsonArrayStream(outChunks)
        : concatChunks(outChunks);
      return {
        kind: "response",
        response: new Response(fastBody as BodyInit, { status: 200, headers }),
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
  const readGuard = createStreamReadGuard({
    reader,
    clientSignal: ctx.clientSignal,
    drainSignal: ctx.drainSignal,
    abortUpstream,
  });
  const initialOutChunks: Uint8Array[] = [];
  const terminalChunks = createTerminalBuffer();
  let upstreamDone = false;
  let sawFirstByte = false;
  let ttftMs = 0;

  const consumeInitialEventsSync = (events: readonly SSEEvent[]): void => {
    for (let i = 0; i < events.length; i++) {
      const frame = providerStream.consume(events[i]!, !sawFirstByte);
      const hold = frame.terminal || providerStream.holdTerminal;
      let produced = false;
      const chunks = frame.chunks;
      for (let j = 0; j < chunks.length; j++) {
        const chunk = chunks[j]!;
        if (hold) {
          terminalChunks.push(chunk);
        } else {
          initialOutChunks.push(chunk);
          produced = true;
        }
      }
      if (
        !sawFirstByte &&
        (produced || frame.hasTargetContent || frame.hasTargetText || chunks.length > 0)
      ) {
        sawFirstByte = true;
        ttftMs = performance.now() - attemptStartedAtMs;
      }
    }
  };

  const consumeInitialEventsAsync = async (events: readonly SSEEvent[]): Promise<void> => {
    for (let i = 0; i < events.length; i++) {
      const frame = providerStream.consume(events[i]!, !sawFirstByte);
      const hold = frame.terminal || providerStream.holdTerminal;
      let produced = false;
      const chunks = frame.chunks;
      for (let j = 0; j < chunks.length; j++) {
        const chunk = chunks[j]!;
        if (hold) {
          terminalChunks.push(chunk);
        } else {
          const processed = await policy.consumeChunk(chunk, false);
          for (let k = 0; k < processed.length; k++) {
            initialOutChunks.push(processed[k]!);
            produced = true;
          }
        }
      }
      if (!sawFirstByte && produced) {
        sawFirstByte = true;
        ttftMs = performance.now() - attemptStartedAtMs;
      }
    }
  };

  try {
    const firstByteDeadlineMs = performance.now() + deps.config.firstContentTimeoutMs;
    while (!sawFirstByte) {
      const remainingMs = firstByteDeadlineMs - performance.now();
      if (remainingMs <= 0) {
        const timeoutErr = new ModelError(
          504,
          "first_content_timeout",
          "Upstream first content timeout",
        );
        abortUpstream?.(timeoutErr);
        throw timeoutErr;
      }
      const readRes = await readGuard.read(Math.max(1, Math.ceil(remainingMs)));
      if (readRes.done) {
        upstreamDone = true;
        const { events, error } = decoder.read(EMPTY_BYTES, true);
        if (error) throw error;
        if (policyActive) await consumeInitialEventsAsync(events);
        else consumeInitialEventsSync(events);
        break;
      }
      const { events, error } = decoder.read(readRes.value, false);
      if (error) throw error;
      if (policyActive) await consumeInitialEventsAsync(events);
      else consumeInitialEventsSync(events);
    }

    if (upstreamDone) {
      readGuard.dispose();
      if (decoder.incomplete) {
        throw new ModelError(502, "stream_interrupted", "Upstream ended with incomplete frame");
      }
      providerStream.assertComplete();
      const usage = resolveStreamUsage({
        providerStream,
        estimatedInputTokens,
        completedCleanly: true,
        deliveredAnyContent:
          providerStream.hasTargetOutput || initialOutChunks.length > 0 || policy.hasPending,
      });
      let policyError: PolicyBlockError | null = null;
      try {
        const finalized = providerStream.finalize(usage);
        terminalChunks.push(...finalized);
        if (!policyActive) {
          for (const chunk of terminalChunks) {
            initialOutChunks.push(chunk);
          }
        } else {
          for (const chunk of terminalChunks) {
            for (const processed of await policy.consumeChunk(chunk, true)) {
              initialOutChunks.push(processed);
            }
          }
          for (const flushed of await policy.finalize(ctx.clientSignal)) {
            initialOutChunks.push(flushed);
          }
        }
      } catch (err) {
        if (err instanceof PolicyBlockError) policyError = err;
        else throw err;
      }
      reader.releaseLock();

      const latencyMs = performance.now() - attemptStartedAtMs;
      const effectiveTtft = ttftMs > 0 ? ttftMs : latencyMs;
      const settled = await accounting.settleSuccess({
        candidate,
        primaryCandidate,
        usage,
        latencyMs,
        ttftMs: effectiveTtft,
        responseId: responseId.value,
        ...(policyError ? { errorCode: policyError.code } : {}),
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

      const finalStatus = policyError ? policyError.status : 200;
      ctx.attempts?.push({
        channel_id: candidate.route.channelId,
        channel_key_hint: candidate.channelKey.secretHint,
        upstream_model: candidate.route.upstreamModelId,
        status: finalStatus,
        latency_ms: Math.max(0, Math.trunc(latencyMs)),
        ttft_ms: Math.max(0, Math.trunc(effectiveTtft)),
        retry_kind: null,
        error_code: policyError ? policyError.code : null,
      });
      ctx.recordRequestLog?.({
        chargeId: settled.result.chargeId,
        channelId: candidate.route.channelId,
        modelPublicId: candidate.model.publicId,
        httpStatus: finalStatus,
        durationMs: performance.now() - requestStartedAtMs,
        ttftMs: effectiveTtft,
        errorCode: policyError ? policyError.code : null,
        errorMessage: policyError ? policyError.message : null,
        responseId: responseId.value,
      });

      if (policyError) {
        return buildBlockedPolicyResponse(ctx, candidate, policyError);
      }
      const doneBody = decoded.geminiStreamJsonArray
        ? encodeGeminiJsonArrayStream(initialOutChunks)
        : concatChunks(initialOutChunks);
      return {
        kind: "response",
        response: new Response(doneBody as BodyInit, {
          status: 200,
          headers,
        }),
      };
    }
  } catch (error) {
    readGuard.dispose();
    await reader.cancel().catch(() => undefined);
    try {
      reader.releaseLock();
    } catch {}
    if (policyActive) {
      await policy.cancelPending().catch(() => undefined);
    }
    if (error instanceof PolicyBlockError && !accounting.isFinalized) {
      const latencyMs = performance.now() - attemptStartedAtMs;
      const usage = resolveStreamUsage({
        providerStream,
        estimatedInputTokens,
        completedCleanly: false,
        deliveredAnyContent: true,
      });
      const settled = await accounting.settleSuccess({
        candidate,
        primaryCandidate,
        usage,
        latencyMs,
        ttftMs: ttftMs > 0 ? ttftMs : latencyMs,
        responseId: responseId.value,
        errorCode: error.code,
      });
      deps.router.recordKeySuccess(candidate.channelKey.id);
      ctx.attempts?.push({
        channel_id: candidate.route.channelId,
        channel_key_hint: candidate.channelKey.secretHint,
        upstream_model: candidate.route.upstreamModelId,
        status: error.status,
        latency_ms: Math.max(0, Math.trunc(latencyMs)),
        ttft_ms: Math.max(0, Math.trunc(ttftMs > 0 ? ttftMs : latencyMs)),
        retry_kind: null,
        error_code: error.code,
      });
      ctx.recordRequestLog?.({
        chargeId: settled.result.chargeId,
        channelId: candidate.route.channelId,
        modelPublicId: candidate.model.publicId,
        httpStatus: error.status,
        durationMs: performance.now() - requestStartedAtMs,
        ttftMs: ttftMs > 0 ? ttftMs : latencyMs,
        errorCode: error.code,
        errorMessage: error.message,
        responseId: responseId.value,
      });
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

  readGuard.pause();

  return {
    kind: "response",
    response: createConversationReadableStream({
      deps,
      accounting,
      candidate,
      primaryCandidate,
      requestId: ctx.requestId,
      organizationId: ctx.apiKey.organizationId,
      operation: targetProtocol,
      estimatedInputTokens,
      requestStartedAtMs,
      attemptStartedAtMs,
      ttftMs,
      clientSignal: ctx.clientSignal,
      drainSignal: ctx.drainSignal,
      handoffStreamLifecycle: ctx.handoffStreamLifecycle,
      attempts: ctx.attempts,
      recordRequestLog: ctx.recordRequestLog,
      reader,
      readGuard,
      decoder,
      providerStream,
      policy,
      initialOutChunks,
      terminalChunks,
      responseId,
      headers,
      geminiStreamJsonArray: decoded.geminiStreamJsonArray === true,
    }),
  };
}

export function handleStreamResponse(input: HandleStreamInput): Promise<AttemptResult> {
  if (isConversationalOperation(input.ctx.decoded.operation)) {
    return handleConversationStream(input);
  }
  return handleRelayStream(input);
}
