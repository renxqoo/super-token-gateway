import {
  createProviderRelayStream,
  estimateTokensFromPlaintext,
  formatProtocolError,
  isReviewedOperation,
  UpstreamStreamError,
  type PreparedUpstreamRequest,
  type ProviderStream,
} from "@gateway/ai";
import { ModelError, type Usage } from "@gateway/ai/values";
import { GatewayError, type FastUpstreamResult } from "@gateway/contracts";
import type { DispatchCandidate } from "../../../routing.ts";
import type { RequestAccounting } from "../../accounting.ts";
import type { AttemptResult, GatewayDeps, RequestContext } from "../../types.ts";
import { createStreamResponsePolicy, PolicyBlockError } from "./stream-policy.ts";

export type HandleStreamInput = {
  readonly deps: GatewayDeps;
  readonly ctx: RequestContext;
  readonly accounting: RequestAccounting;
  readonly candidate: DispatchCandidate;
  readonly primaryCandidate?: DispatchCandidate | undefined;
  readonly prepared: PreparedUpstreamRequest;
  readonly fastResult: FastUpstreamResult;
  readonly upstreamStatus: number;
  readonly attemptStartedAtMs: number;
};

export const EMPTY_BYTES = new Uint8Array(0);
const utf8Encoder = new TextEncoder();

export function resolveStreamUsage(input: {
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

export function extractStreamResponseId(body: Record<string, unknown> | undefined): string | null {
  if (!body) return null;
  if (typeof body.id === "string" && body.id.length > 0) return body.id;
  if (typeof body.responseId === "string" && body.responseId.length > 0) return body.responseId;
  const nestedMessage = body.message;
  if (nestedMessage && typeof nestedMessage === "object" && !Array.isArray(nestedMessage)) {
    const id = (nestedMessage as Record<string, unknown>).id;
    if (typeof id === "string" && id.length > 0) return id;
  }
  const nestedResponse = body.response;
  if (nestedResponse && typeof nestedResponse === "object" && !Array.isArray(nestedResponse)) {
    const id = (nestedResponse as Record<string, unknown>).id;
    if (typeof id === "string" && id.length > 0) return id;
  }
  return null;
}

export function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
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

export function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  clientSignal?: AbortSignal,
  drainSignal?: AbortSignal,
) {
  if (clientSignal?.aborted) {
    return Promise.reject(new ModelError(499, "client_aborted", "Client disconnected"));
  }
  if (drainSignal?.aborted) {
    return Promise.reject(new ModelError(503, "gateway_draining", "Gateway is shutting down"));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onClientAbort: (() => void) | undefined;
  let onDrainAbort: (() => void) | undefined;
  return Promise.race([
    reader.read(),
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new ModelError(502, "stream_idle_timeout", "Upstream stream idle timeout")),
        idleTimeoutMs,
      );
      timer.unref();
      if (clientSignal) {
        onClientAbort = () => reject(new ModelError(499, "client_aborted", "Client disconnected"));
        clientSignal.addEventListener("abort", onClientAbort, { once: true });
      }
      if (drainSignal) {
        onDrainAbort = () =>
          reject(new ModelError(503, "gateway_draining", "Gateway is shutting down"));
        drainSignal.addEventListener("abort", onDrainAbort, { once: true });
      }
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
    if (clientSignal && onClientAbort) clientSignal.removeEventListener("abort", onClientAbort);
    if (drainSignal && onDrainAbort) drainSignal.removeEventListener("abort", onDrainAbort);
  });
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

export function baseStreamHeaders(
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

function isTerminalClientError(error: unknown): boolean {
  if (error instanceof UpstreamStreamError) {
    return error.provider.retry_kind === "client_error";
  }
  return error instanceof ModelError && error.status >= 400 && error.status < 500;
}

export async function handlePreFirstByteError(input: {
  error: unknown;
  ctx: RequestContext;
  accounting: RequestAccounting;
  candidate: DispatchCandidate;
  attemptStartedAtMs: number;
  fallbackMessage: string;
}): Promise<AttemptResult> {
  const { error, ctx, accounting, candidate, attemptStartedAtMs, fallbackMessage } = input;
  if (accounting.isFinalized) throw error;
  if (ctx.clientSignal.aborted) {
    await accounting.releaseOnFailure({
      candidate,
      latencyMs: performance.now() - ctx.decoded.startedAtMs,
      errorCode: "client_aborted",
    });
    return { kind: "response", response: new Response(null, { status: 499 }) };
  }
  if (ctx.drainSignal.aborted) {
    await accounting.releaseOnFailure({
      candidate,
      latencyMs: performance.now() - ctx.decoded.startedAtMs,
      errorCode: "gateway_draining",
    });
    return {
      kind: "response",
      response: new Response(
        JSON.stringify(
          formatProtocolError(
            ctx.decoded.operation,
            503,
            "gateway_draining",
            "Gateway is shutting down",
            ctx.requestId,
          ),
        ),
        {
          status: 503,
          headers: {
            "content-type": "application/json",
            "x-request-id": ctx.requestId,
          },
        },
      ),
    };
  }
  if (isTerminalClientError(error)) {
    const status =
      error instanceof ModelError && error.status >= 400 && error.status < 500 ? error.status : 400;
    const code =
      error instanceof UpstreamStreamError && typeof error.provider.code === "string"
        ? error.provider.code
        : error instanceof ModelError
          ? error.code
          : "upstream_client_error";
    const message = error instanceof Error ? error.message : fallbackMessage;
    await accounting.releaseOnFailure({
      candidate,
      latencyMs: performance.now() - attemptStartedAtMs,
      errorCode: code,
    });
    return {
      kind: "response",
      response: new Response(
        JSON.stringify(
          formatProtocolError(ctx.decoded.operation, status, code, message, ctx.requestId),
        ),
        {
          status,
          headers: {
            "content-type": "application/json",
            "x-request-id": ctx.requestId,
          },
        },
      ),
    };
  }
  const mapped = mapStreamRetryReason(error);
  return {
    kind: "retry",
    status: error instanceof ModelError ? error.status : 502,
    code: error instanceof ModelError ? error.code : "upstream_stream_error",
    message: error instanceof Error ? error.message : fallbackMessage,
    reason: mapped.reason,
    retryAfterMs: mapped.retryAfterMs,
  };
}

export function buildBlockedPolicyResponse(
  ctx: RequestContext,
  candidate: DispatchCandidate,
  error: PolicyBlockError,
): AttemptResult {
  return {
    kind: "response",
    response: new Response(
      JSON.stringify(
        formatProtocolError(
          ctx.decoded.operation,
          error.status,
          error.code,
          error.message,
          ctx.requestId,
        ),
      ),
      {
        status: error.status,
        headers: {
          "content-type": "application/json",
          "x-request-id": ctx.requestId,
          "x-gateway-channel": candidate.route.channel.name,
        },
      },
    ),
  };
}

export async function handleRelayStream(input: HandleStreamInput): Promise<AttemptResult> {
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

  try {
    let bytes: Uint8Array;
    if (fastResult.fast) {
      if (fastResult.body.byteLength > deps.config.maxBodyBytes) {
        throw new GatewayError(
          502,
          "invalid_upstream",
          "Upstream stream exceeds configured size limit",
        );
      }
      bytes = fastResult.body;
    } else {
      const reader = fastResult.response.body?.getReader();
      if (!reader) {
        bytes = EMPTY_BYTES;
      } else {
        const parts: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          for (;;) {
            const res = await readChunkWithIdleTimeout(
              reader,
              deps.config.streamIdleTimeoutMs,
              ctx.clientSignal,
              ctx.drainSignal,
            );
            if (res.done) break;
            totalBytes += res.value.byteLength;
            if (totalBytes > deps.config.maxBodyBytes) {
              throw new GatewayError(
                502,
                "invalid_upstream",
                "Upstream stream exceeds configured size limit",
              );
            }
            parts.push(res.value);
          }
        } catch (err) {
          await reader.cancel().catch(() => undefined);
          throw err;
        } finally {
          try {
            reader.releaseLock();
          } catch {}
        }
        bytes = concatChunks(parts);
      }
    }

    const { events, error } = decoder.read(bytes, true);
    if (error) throw error;
    for (const event of events) {
      relay.observe(event);
    }
    relay.assertComplete(decoder.incomplete);
    const outChunks: Uint8Array[] = [];
    let policyError: PolicyBlockError | null = null;
    if (
      isReviewedOperation(decoded.operation) &&
      (deps.config.piiGuardMode !== "off" || deps.moderationWebhook !== null)
    ) {
      const policy = createStreamResponsePolicy({
        protocol: decoded.operation,
        piiGuard: deps.piiGuard,
        piiMode: deps.config.piiGuardMode,
        moderationWebhook: deps.moderationWebhook,
        requestId: ctx.requestId,
        organizationId: ctx.apiKey.organizationId,
        modelPublicId: candidate.model.publicId,
        chatReasoningPath: prepared.mergedOverrides.chatReasoningPath,
        maxBufferBytes: deps.config.maxBodyBytes,
      });
      try {
        for (let i = 0; i < events.length; i++) {
          const event = events[i]!;
          const rawChunk = event.wireBytes ?? utf8Encoder.encode(event.wire);
          const isTerminal = event.data === "[DONE]" || i === events.length - 1;
          for (const processed of await policy.consumeChunk(rawChunk, isTerminal)) {
            outChunks.push(processed);
          }
        }
        for (const flushed of await policy.finalize(ctx.clientSignal)) {
          outChunks.push(flushed);
        }
      } catch (err) {
        await policy.cancelPending().catch(() => undefined);
        if (err instanceof PolicyBlockError) {
          policyError = err;
        } else {
          throw err;
        }
      }
    } else {
      for (const event of events) {
        outChunks.push(event.wireBytes ?? utf8Encoder.encode(event.wire));
      }
    }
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
    const settled = await accounting.settleSuccess({
      candidate,
      primaryCandidate,
      usage,
      latencyMs,
      ttftMs: latencyMs,
    });
    deps.router.recordKeySuccess(candidate.channelKey.id);
    deps.router.recordChannelSuccess(candidate.route.channelId, latencyMs);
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
      durationMs: performance.now() - decoded.startedAtMs,
      ttftMs: latencyMs,
      errorCode: policyError ? policyError.code : null,
      errorMessage: policyError ? policyError.message : null,
    });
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
      fallbackMessage: "Upstream media stream error",
    });
  }
}
