import { ModelError, type Protocol, type Usage } from "@gateway/ai/values";
import type { PluginAuditEntry } from "@gateway/ledger";
import { formatProtocolSseError, UpstreamStreamError } from "@gateway/ai";
import { channelFailureKind, type ProviderErrorDetail } from "../observation.ts";
import { canEstimateStreamSettlementError } from "../usage.ts";
import type { createStreamChunkReader, StreamWriter } from "../stream-relay.ts";
import type { AttemptContext, AttemptSettle, ChannelVerdictKind } from "../host.ts";
import { localFaultError } from "../outcome.ts";
import { classifyRequestFailureKind, streamFailureMessage } from "./http.ts";

type ChunkReader = ReturnType<typeof createStreamChunkReader>;

export type StreamFailureEvidence = {
  estimate?: () => Promise<boolean> | boolean;
  describe?: () => ProviderErrorDetail | undefined;
};

export type StreamAttempt = {
  readonly context: AttemptContext;
  readonly waitingForFirstContent: boolean;
  observeFirstContent(): void;
  clientCancelled(): boolean;
  confirmProbe(): void;
  succeed(): void;
  settle: AttemptSettle;
  complete(usage: Usage, audit: PluginAuditEntry[], estimated: boolean | undefined): Promise<void>;
  failMissingUsage(writer: StreamWriter): Promise<void>;
  concludeCancelled(estimate?: () => Promise<boolean> | boolean): Promise<void>;
  stopFrame(): Uint8Array;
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
  abortedFrame(): Uint8Array | undefined;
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

function closeQuietly(writer: StreamWriter): void {
  try {
    writer.close();
  } catch {
    void 0;
  }
}

function streamLifecycle(context: AttemptContext, control: StreamControl): StreamAttempt {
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
  let firstContentAt: number | undefined;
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
  return {
    context,
    get waitingForFirstContent() {
      return firstContentAt === undefined;
    },
    observeFirstContent() {
      firstContentAt ??= performance.now();
      telemetry.observeRoutingContent();
    },
    clientCancelled: control.clientCancelled,
    confirmProbe() {
      if (channel.probing && !channel.resolved) succeed();
    },
    succeed,
    settle,
    async complete(usage, audit, estimated) {
      telemetry.noteRoutingOutcome("complete");
      await settle({
        usage,
        plugin_audit: audit,
        charge_policy: "CHARGE_CUSTOMER",
        moderation_blocked: false,
        ...(control.clientCancelled() && !control.durationTimeout()
          ? { allowAfterClientAbort: true }
          : {}),
      });
      if (estimated) telemetry.noteEstimatedUsage();
      const outTokens = Number(usage.output_tokens ?? 0);
      const generationMs =
        firstContentAt === undefined ? undefined : Math.max(1, performance.now() - firstContentAt);
      if (outTokens > 0 && generationMs !== undefined) {
        deps.router.recordThroughput(candidate.channel.id, outTokens, generationMs);
      }
      const cacheWriteTokens =
        Number(usage.cache_write_tokens ?? 0) +
        Number(usage.cache_write_5m_tokens ?? 0) +
        Number(usage.cache_write_1h_tokens ?? 0);
      deps.healthCollector?.recordAttemptOutcome({
        channelId: candidate.channel.id,
        model: context.request.model.name,
        success: true,
        ttftMs: firstContentAt === undefined ? undefined : firstContentAt - context.startedAt,
        generationMs,
        outputTokens: outTokens,
        inputTokens: Number(usage.input_tokens ?? 0),
        cachedInputTokens: Number(usage.cached_input_tokens ?? 0),
        cacheWriteTokens,
      });
      context.request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, true);
      succeed();
    },
    async failMissingUsage(writer) {
      usageMissing = true;
      telemetry.setFailureKind?.("logical_stream_error");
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
      telemetry.emitAccessLog(502, "invalid_upstream_usage");
      await writer.enqueue(
        errorFrame(502, "invalid_upstream_usage", "Stream finished without usage metadata"),
      );
      writer.close();
    },
    async concludeCancelled(estimate) {
      if ((await estimate?.()) !== true) await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(499, "client_aborted");
    },
    stopFrame() {
      if (pluginSignal.aborted) {
        telemetry.emitAccessLog(503, "plugin_revoked");
        return errorFrame(503, "plugin_revoked", pluginSignal.reason.message);
      }
      const quotaLost = resources.quotaLost(true);
      const code = quotaLost ? "rate_limit_unavailable" : "stream_interrupted";
      telemetry.emitAccessLog(503, code);
      return errorFrame(
        503,
        code,
        quotaLost ? "Shared concurrency permit was revoked" : "Gateway interrupted the stream",
      );
    },
    async fail(err, writer, evidence) {
      if (err instanceof UpstreamStreamError)
        telemetry.recordAttemptFailure(
          "upstream_stream_error",
          err.provider.retry_kind,
          evidence.describe?.(),
        );
      const clientAborted = control.clientCancelled();
      const { status, code, localFault } = classifyStreamError(err);
      if (accounting.isSettled || usageMissing) {
        if (clientAborted) {
          telemetry.emitAccessLog(499, "client_aborted");
          return true;
        }
        telemetry.emitAccessLog(status, code);
        closeQuietly(writer);
        return false;
      }
      const estimated =
        !localFault &&
        canEstimateStreamSettlementError(code) &&
        (await evidence.estimate?.()) === true;
      if (!estimated) await accounting.finalizeHold("unknown");
      const provider = err instanceof UpstreamStreamError ? err.provider : undefined;
      const kind = provider?.retry_kind ?? "retryable";
      if (
        !clientAborted &&
        !control.stopped() &&
        !localFault &&
        code !== "ledger_commit_failed" &&
        kind !== "client_error"
      ) {
        telemetry.recordAttemptFailure(
          code,
          channelFailureKind(code),
          code === "provider_stream_error" ? evidence.describe?.() : undefined,
        );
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
        failChannel(
          kind === "retryable" && healthFailureKind === "stream_interrupted"
            ? "stream_interrupted"
            : kind,
          provider?.retry_after_ms,
        );
      }
      if (clientAborted) {
        telemetry.emitAccessLog(499, "client_aborted");
        return true;
      }
      if (localFault && !control.stopped()) telemetry.recordAttemptFailure(code);
      telemetry.emitAccessLog(status, code);
      try {
        await writer.enqueue(errorFrame(status, code, streamFailureMessage(err)));
        writer.close();
      } catch {
        void 0;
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

function openStreamControl(context: AttemptContext) {
  const {
    request: { c, state, maxStreamDurationMs },
    resources,
    attempt,
    pluginSignal,
  } = context;
  const linked = resources.link([c.req.raw.signal, pluginSignal], true, false);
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
  const clientCancelled = () => cancelled || c.req.raw.signal.aborted;
  return {
    signal,
    durationTimeout: () => durationTimeout,
    clientCancelled,
    stopped: () => signal.aborted,
    release() {
      cancelDuration();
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
  return { ...streamLifecycle(context, control), durationTimeout: control.durationTimeout };
}

export function openRelayedStreamAttempt(
  context: AttemptContext,
  tracedUpstreamProtocol: Protocol | null,
): RelayedStreamAttempt {
  const {
    request: { c },
    resources,
    telemetry,
    pluginSignal,
  } = context;
  context.attempt.cancelTimeout();
  const control = openStreamControl(context);
  const { signal, clientCancelled } = control;
  const lifecycle = streamLifecycle(context, control);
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
    abortedFrame: () => (c.req.raw.signal.aborted ? undefined : lifecycle.stopFrame()),
  };
}
