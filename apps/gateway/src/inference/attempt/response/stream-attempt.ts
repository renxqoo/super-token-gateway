import { recordHardRejection } from "../quarantine.ts";
import { ModelError, type Protocol, type Usage } from "@gateway/ai/values";
import type { EstimatedTokenDimension, PluginAuditEntry } from "@gateway/ledger";
import {
  formatProtocolSseError,
  UpstreamStreamError,
  withoutOutputUsage,
  type StreamBillingEvidence,
} from "@gateway/ai";
import { channelFailureKind, type ProviderErrorDetail } from "../observation.ts";
import { canEstimateStreamSettlementError } from "../usage.ts";
import type { createStreamChunkReader, StreamWriter } from "../stream-relay.ts";
import type { AttemptContext, AttemptSettle, ChannelVerdictKind } from "../host.ts";
import { localFaultError } from "../outcome.ts";
import { classifyRequestFailureKind, streamFailureMessage, upstreamRejection } from "./http.ts";
import { logGatewayErrorMessage } from "../../../inference-request-log.ts";

type ChunkReader = ReturnType<typeof createStreamChunkReader>;

export type StreamFailureEvidence = {
  estimate?: () => Promise<boolean> | boolean;
  describe?: () => ProviderErrorDetail | undefined;
};

export type StreamAttempt = {
  readonly context: AttemptContext;
  clientCancelled(): boolean;
  confirmProbe(): void;
  succeed(): void;
  settle: AttemptSettle;
  complete(
    usage: Usage,
    audit: PluginAuditEntry[],
    estimatedDimensions?: EstimatedTokenDimension[],
    noBusinessOutput?: boolean,
    pendingUsage?: boolean,
  ): Promise<void>;
  failMissingUsage(writer: StreamWriter, evidence?: StreamBillingEvidence): Promise<void>;
  concludeCancelled(estimate?: () => Promise<boolean> | boolean): Promise<void>;
  stopFrame(canEnqueue: boolean): Uint8Array;
  emitTerminal(status: number, code: string): void;
  fail(err: unknown, writer: StreamWriter, evidence: StreamFailureEvidence): Promise<boolean>;
  end(): void;
};

export type RelayedStreamAttempt = StreamAttempt & {
  readonly tracedUpstreamProtocol: Protocol | null;
  readonly signal: AbortSignal;
  readonly durationTimeout: Error | undefined;
  read(
    reader: ChunkReader,
    blocked: () => boolean,
  ): Promise<Awaited<ReturnType<ChunkReader["read"]>> | null>;
  cancel(): void;
  readonly awaitingFirstContent: boolean;
  confirmFirstContent(): void;
  abortedFrame(canEnqueue: boolean): Uint8Array | undefined;
};

type StreamControl = {
  signal: AbortSignal;
  durationTimeout(): Error | undefined;
  clientCancelled(): boolean;
  stopped(): boolean;
  release(): void;
};

function classifyStreamError(err: unknown): { status: number; code: string; localFault: boolean } {
  const localFault = localFaultError(err);
  if (localFault) return { status: localFault.status, code: localFault.code, localFault: true };
  return err instanceof ModelError
    ? { status: err.status, code: err.code, localFault: false }
    : { status: 502, code: "stream_interrupted", localFault: false };
}

function firstContentTimedOut(reason: unknown): boolean {
  return reason instanceof Error && reason.message === "attempt_timeout";
}

function closeQuietly(writer: StreamWriter): void {
  try {
    writer.close();
  } catch {
    void 0;
  }
}

function streamLifecycle(
  context: AttemptContext,
  control: StreamControl,
  relayed = false,
): StreamAttempt {
  const {
    request: { deps, operation, requestId },
    resources,
    telemetry,
    accounting,
    candidate,
    pluginSignal,
  } = context;
  const channel = context.holdChannel();
  let usageMissing = false;
  const releaseRequest = resources.handToStream();
  deps.metrics.activeStreams++;
  const succeed = () => channel.succeed(context.latencyMs);
  const failChannel = (kind: ChannelVerdictKind, retryAfterMs: number | undefined) =>
    channel.fail(kind, retryAfterMs, performance.now() - context.startedAt);
  const settle: AttemptSettle = (details) => {
    if (details.allowAfterClientAbort) {
      pluginSignal.throwIfAborted();
      if (resources.serverInterrupted(true)) {
        throw resources.serverAdmissionError(resources.quotaLost(true));
      }
    } else {
      control.signal.throwIfAborted();
    }
    return context.settle(details);
  };
  const errorFrame = (status: number, code: string, message: string) =>
    formatProtocolSseError(operation, status, code, message, requestId);
  const emitTerminal = (status: number, code: string) => {
    if (control.clientCancelled()) telemetry.emitAccessLog(499, "client_aborted");
    else if (!relayed || !control.stopped()) telemetry.emitAccessLog(status, code);
  };
  return {
    context,
    emitTerminal,
    clientCancelled: control.clientCancelled,
    confirmProbe() {
      if (channel.probing && !channel.resolved) succeed();
    },
    succeed,
    settle,
    async complete(usage, audit, estimatedDimensions, noBusinessOutput, pendingUsage = false) {
      const estimated = Boolean(estimatedDimensions?.length);
      telemetry.noteRoutingOutcome("complete");
      if (!pendingUsage)
        telemetry.observeAttempt({
          billing_usage: {
            status: "complete",
            source: estimated ? "estimated" : "observed",
            ...(estimatedDimensions && { estimated_dimensions: estimatedDimensions }),
          },
        });
      await settle({
        terminalDelivery: true,
        pendingUsage,
        usage,
        noBusinessOutput: Boolean(noBusinessOutput || control.clientCancelled()),
        plugin_audit: audit,
        charge_policy: "CHARGE_CUSTOMER",
        moderation_blocked: false,
        ...(control.clientCancelled() && !control.durationTimeout()
          ? { allowAfterClientAbort: true }
          : {}),
      });
      if (estimated) telemetry.noteEstimatedUsage();
      const outTokens = Number(usage.output_tokens ?? 0);
      const totalDurationMs = Math.max(1, performance.now() - context.startedAt);
      if (outTokens > 0) {
        deps.router.recordThroughput(candidate.channel.id, outTokens, totalDurationMs);
      }
      const cacheWriteTokens =
        usage.cache_write_tokens !== undefined
          ? Number(usage.cache_write_tokens)
          : Number(usage.cache_write_5m_tokens ?? 0) + Number(usage.cache_write_1h_tokens ?? 0);
      deps.healthCollector?.recordAttemptOutcome({
        channelId: candidate.channel.id,
        model: context.request.model.name,
        success: true,
        failoverIn: context.isFailover,
        ttftMs: telemetry.firstContentMs,
        generationMs: totalDurationMs,
        outputTokens: outTokens,
        inputTokens: Number(usage.input_tokens ?? 0),
        cachedInputTokens: Number(usage.cached_input_tokens ?? 0),
        cacheWriteTokens,
      });
      context.request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, true);
      succeed();
    },
    async failMissingUsage(writer, evidence) {
      usageMissing = true;
      telemetry.setFailureKind?.("logical_stream_error");
      const usage =
        evidence?.usage &&
        (evidence.finalOutputUsage ? evidence.usage : withoutOutputUsage(evidence.usage));
      telemetry.observeAttempt({
        billing_usage: {
          status: usage && Object.keys(usage).length ? "incomplete" : "missing",
          ...(usage && { missing_dimensions: context.pricing.missingUsageDimensions(usage) }),
        },
      });
      telemetry.observeGatewayError(
        "invalid_upstream_usage",
        "Stream finished without usable billing metadata",
        "usage",
      );
      deps.metrics.recordUpstreamError(candidate.channel.name, "missing_usage");
      deps.healthCollector?.recordAttemptOutcome({
        channelId: candidate.channel.id,
        model: context.request.model.name,
        success: false,
        failureKind: "logical_stream_error",
      });
      context.request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
      failChannel("retryable", undefined);
      await accounting.finalizeHold("unknown");
      try {
        await writer.enqueue(
          errorFrame(502, "invalid_upstream_usage", "Stream finished without usage metadata"),
        );
        telemetry.noteClientTerminalError("invalid_upstream_usage");
        writer.close();
      } finally {
        emitTerminal(502, "invalid_upstream_usage");
      }
    },
    async concludeCancelled(estimate) {
      telemetry.observeGatewayError("client_aborted", "Client disconnected");
      if ((await estimate?.()) !== true) await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(499, "client_aborted");
    },
    stopFrame(canEnqueue) {
      if (pluginSignal.aborted) {
        if (canEnqueue) telemetry.noteClientTerminalError("plugin_revoked");
        telemetry.emitAccessLog(503, "plugin_revoked");
        return errorFrame(503, "plugin_revoked", pluginSignal.reason.message);
      }
      if (firstContentTimedOut(control.signal.reason)) {
        telemetry.setFailureKind?.("first_content_timeout");
        telemetry.recordAttemptFailure("upstream_timeout", "timeout");
        deps.metrics.recordUpstreamError(candidate.channel.name, "timeout");
        deps.healthCollector?.recordAttemptOutcome({
          channelId: candidate.channel.id,
          model: context.request.model.name,
          success: false,
          failureKind: "first_content_timeout",
        });
        failChannel("retryable", undefined);
        if (canEnqueue) telemetry.noteClientTerminalError("upstream_timeout");
        telemetry.emitAccessLog(504, "upstream_timeout");
        return errorFrame(504, "upstream_timeout", "Upstream exceeded its first-content deadline");
      }
      const quotaLost = resources.quotaLost(true);
      const code = quotaLost ? "rate_limit_unavailable" : "stream_interrupted";
      if (canEnqueue) telemetry.noteClientTerminalError(code);
      telemetry.emitAccessLog(503, code);
      return errorFrame(
        503,
        code,
        quotaLost ? "Shared concurrency permit was revoked" : "Gateway interrupted the stream",
      );
    },
    async fail(err, writer, evidence) {
      const provider = err instanceof UpstreamStreamError ? err.provider : undefined;
      const providerReportedError =
        err instanceof ModelError &&
        (err.code === "provider_stream_error" || err.code === "upstream_stream_error");
      const failure = providerReportedError
        ? upstreamRejection(provider?.retry_kind ?? "retryable")
        : err;
      const { status, code, localFault } = classifyStreamError(failure);
      if (providerReportedError)
        telemetry.recordAttemptFailure(
          code,
          provider?.retry_kind ?? "protocol",
          evidence.describe?.(),
        );
      telemetry.ensureGatewayError(
        code,
        logGatewayErrorMessage(streamFailureMessage(failure)) ?? undefined,
      );
      if (code === "invalid_upstream_usage" || code === "usage_alias_conflict")
        telemetry.observeAttempt({
          billing_usage: { status: code === "usage_alias_conflict" ? "conflict" : "invalid" },
        });
      const kind = provider?.retry_kind ?? "retryable";
      const hardRejection =
        !control.clientCancelled() && !control.stopped() && !localFault
          ? recordHardRejection(
              { ...context, channel },
              candidate.channel,
              kind,
              provider?.health_scope,
              undefined,
              performance.now() - context.startedAt,
            )
          : undefined;
      if (hardRejection) await hardRejection;
      if (accounting.isSettled || usageMissing) {
        await accounting.reviewUnconfirmedDelivery();
        if (control.clientCancelled()) {
          telemetry.emitAccessLog(499, "client_aborted");
          return true;
        }
        closeQuietly(writer);
        emitTerminal(status, code);
        return false;
      }
      const estimated =
        !localFault &&
        canEstimateStreamSettlementError(code) &&
        (await evidence.estimate?.()) === true;
      if (!estimated) await accounting.finalizeHold("unknown");
      if (
        !control.clientCancelled() &&
        !control.stopped() &&
        !localFault &&
        code !== "ledger_commit_failed" &&
        kind !== "client_error"
      ) {
        if (!providerReportedError) telemetry.recordAttemptFailure(code, channelFailureKind(code));
        const healthFailureKind = classifyRequestFailureKind(code, status) ?? "stream_interrupted";
        telemetry.setFailureKind?.(healthFailureKind);
        deps.metrics.recordUpstreamError(candidate.channel.name, "stream_interrupted");
        deps.healthCollector?.recordAttemptOutcome({
          channelId: candidate.channel.id,
          model: context.request.model.name,
          success: false,
          failureKind: healthFailureKind,
        });
        context.request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
        if (!hardRejection && kind !== "model_unavailable")
          failChannel(
            kind === "retryable" && healthFailureKind === "stream_interrupted"
              ? "stream_interrupted"
              : kind,
            provider?.retry_after_ms,
          );
      }
      if (control.clientCancelled()) {
        telemetry.emitAccessLog(499, "client_aborted");
        return true;
      }
      if (localFault && !control.stopped()) telemetry.recordAttemptFailure(code);
      try {
        await writer.enqueue(errorFrame(status, code, streamFailureMessage(failure)));
        telemetry.noteClientTerminalError(code);
        writer.close();
      } catch {
        void 0;
      } finally {
        emitTerminal(status, code);
      }
      return false;
    },
    end() {
      deps.metrics.activeStreams--;
      control.release();
      channel.release();
      releaseRequest();
    },
  };
}

function openStreamControl(context: AttemptContext, firstContentSignal?: AbortSignal) {
  const {
    request: { c, state, maxStreamDurationMs },
    resources,
    attempt,
    pluginSignal,
  } = context;
  const linked = resources.link([c.req.raw.signal, pluginSignal], true, false);
  const onFirstContentAbort = () => {
    if (firstContentTimedOut(firstContentSignal?.reason))
      linked.trigger(firstContentSignal?.reason);
  };
  firstContentSignal?.addEventListener("abort", onFirstContentAbort, { once: true });
  if (firstContentSignal?.aborted) onFirstContentAbort();
  const signal = linked.signal;
  const abort = (reason: unknown) => {
    attempt.abort(reason);
    linked.trigger(reason);
  };
  resources.setAbortNotify(abort);
  let durationTimeout: Error | undefined;
  const expireDuration = () => {
    durationTimeout = new Error("Upstream stream exceeded its maximum duration");
    abort(durationTimeout);
  };
  const cancelDuration =
    maxStreamDurationMs >= 5000
      ? state.deadlines.scheduleCoarse(maxStreamDurationMs, expireDuration)
      : state.deadlines.schedule(maxStreamDurationMs, expireDuration);
  let cancelled = false;
  const clientCancelled = () => cancelled || resources.clientCancelled();
  return {
    signal,
    durationTimeout: () => durationTimeout,
    clientCancelled,
    stopped: () => signal.aborted,
    release() {
      cancelDuration();
      firstContentSignal?.removeEventListener("abort", onFirstContentAbort);
      linked.dispose();
      resources.clearAbortNotifyIf(abort);
    },
    cancel() {
      cancelled = true;
      abort(new Error("client_cancelled"));
    },
  };
}

export function openBufferedStreamAttempt(context: AttemptContext) {
  context.attempt.finishExchange();
  const control = openStreamControl(context);
  const lifecycle = streamLifecycle(context, control);
  return {
    ...lifecycle,
    durationTimeout: control.durationTimeout,
    signal: control.signal,
    cancel: control.cancel,
    abortedFrame: (canEnqueue: boolean) =>
      control.clientCancelled() ? undefined : lifecycle.stopFrame(canEnqueue),
  };
}

export function openRelayedStreamAttempt(
  context: AttemptContext,
  tracedUpstreamProtocol: Protocol | null,
  waitForFirstContent: boolean,
): RelayedStreamAttempt {
  const { resources, telemetry, pluginSignal } = context;
  const attempt = context.attempt;
  let waiting = waitForFirstContent;
  if (!waiting) attempt.cancelTimeout();
  const control = openStreamControl(context, waiting ? attempt.signal() : undefined);
  const { signal, clientCancelled } = control;
  const lifecycle = streamLifecycle(context, control, true);
  return {
    ...lifecycle,
    tracedUpstreamProtocol,
    signal,
    get durationTimeout() {
      return control.durationTimeout();
    },
    async read(reader, blocked) {
      const awaitingUpstream = !signal.aborted;
      try {
        return await reader.read();
      } catch (error) {
        if (blocked()) return null;
        if (
          awaitingUpstream &&
          signal.aborted &&
          signal.reason === control.durationTimeout() &&
          !clientCancelled() &&
          !pluginSignal.aborted &&
          !resources.interrupted(true)
        ) {
          telemetry.noteRoutingOutcome("failed");
        }
        throw error;
      }
    },
    cancel: control.cancel,
    get awaitingFirstContent() {
      return waiting;
    },
    confirmFirstContent() {
      if (waiting) {
        waiting = false;
        attempt.cancelTimeout();
      }
    },
    end() {
      if (waiting) attempt.cancelTimeout();
      lifecycle.end();
    },
    abortedFrame: (canEnqueue) => (clientCancelled() ? undefined : lifecycle.stopFrame(canEnqueue)),
  };
}
