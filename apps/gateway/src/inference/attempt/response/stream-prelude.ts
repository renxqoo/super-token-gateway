import { ModelError, isConversationalOperation } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import type { Protocol } from "@gateway/ai/values";
import {
  evaluateErrorRules,
  hasSseSubstantiveContent,
  isNamedStreamFailure,
  matchesMediaStreamTerminal,
  type MatchedProviderError,
  parseProviderJson,
  parseProviderSseObject,
  requireWasmHooks,
  type SSEEvent,
  type WasmProviderStreamOutput,
  wasmProviderError,
} from "@gateway/ai";
import { peekStream } from "../stream-relay.ts";
import { upstreamRejection } from "./http.ts";
import { observeLogicalRejection } from "./logical-rejection.ts";
import type { AttemptContext, RetryAttempt } from "../host.ts";
import type { ProviderErrorDetail } from "../observation.ts";
import { localFaultError } from "../outcome.ts";

export type WasmPrelude = {
  event: string;
  data: string;
  result: WasmProviderStreamOutput;
};

export async function inspectStreamPrelude(
  context: AttemptContext,
  isWasmStreamProvider: boolean,
  tracedUpstreamProtocol: Protocol | null,
  retryBeforeStreamOutput = false,
  firstContentDeadlineRequired = false,
): Promise<
  | {
      upstreamBody: ReadableStream<Uint8Array> | null;
      fastSseBody?: Uint8Array;
      wasmPrelude: WasmPrelude | undefined;
    }
  | RetryAttempt
> {
  const {
    request: { deps, operation, billingAccount },
    resources,
    telemetry,
    accounting,
    candidate: cand,
    prepared,
    attempt,
    pluginSignal,
    fastResult,
    upstreamResp,
    isUpstreamSse,
    startedAt,
    upstreamStatus,
    describeFailure,
    describeEventFailure,
    observeResponse,
    releaseBackups,
    channel,
    rejectedOutcome,
  } = context;
  const mediaTerminal = prepared.mergedOverrides.media_stream_terminal;
  const errorRules = prepared.mergedOverrides.error_rules;
  const checksProviderError = errorRules.some((rule) =>
    (rule.when_http_status ?? [200]).includes(upstreamStatus),
  );
  const waitForFirstContent = retryBeforeStreamOutput || firstContentDeadlineRequired;
  const needsPrelude =
    (waitForFirstContent || isWasmStreamProvider || checksProviderError) &&
    (isUpstreamSse || prepared.streamFraming.binary);
  if (fastResult.fast && isUpstreamSse && !prepared.streamFraming.binary && !needsPrelude) {
    return { upstreamBody: null, fastSseBody: fastResult.body, wasmPrelude: undefined };
  }
  let upstreamBody: ReadableStream<Uint8Array> | null = fastResult.fast
    ? new Response(fastResult.body as BodyInit).body
    : upstreamResp!.body;
  let wasmPrelude: WasmPrelude | undefined;
  if (needsPrelude && (upstreamBody || waitForFirstContent)) {
    telemetry.setStage("stream_prelude");
    const decoder = prepared.streamFraming.createDecoder();
    let logicalError: MatchedProviderError | null = null;
    let providerError: ProviderErrorDetail | undefined;
    let first: SSEEvent | undefined;
    try {
      if (upstreamBody) {
        const peeked = await peekStream(
          upstreamBody,
          (chunk): SSEEvent | undefined => {
            const { events, error: framingError } = decoder.read(chunk);
            telemetry.requestTrace?.observeUpstream(events, tracedUpstreamProtocol);
            const frame = events.find((event) => {
              if (
                isNamedStreamFailure(event.event) ||
                matchesMediaStreamTerminal(mediaTerminal, event.event)
              ) {
                return true;
              }
              if (event.data === "") return false;
              if (event.data === "[DONE]") return true;
              if (isWasmStreamProvider || !tracedUpstreamProtocol || !waitForFirstContent) {
                return true;
              }
              if (checksProviderError && event.data.trimStart().startsWith("{")) {
                try {
                  const parsed = parseProviderJson(event.data);
                  if (evaluateErrorRules(upstreamStatus, parsed, errorRules)) return true;
                } catch {
                  return true;
                }
              }
              return hasSseSubstantiveContent(event, tracedUpstreamProtocol);
            });
            if (!frame && framingError) throw framingError;
            return frame;
          },
          attempt.signal(),
        );
        upstreamBody = peeked.body;
        first = peeked.found;
      }
      if (waitForFirstContent && !first) {
        throw new GatewayError(
          502,
          "stream_truncated",
          "Upstream ended before sending a stream frame",
        );
      }
      if (
        checksProviderError &&
        first?.data &&
        first.data !== "[DONE]" &&
        !(
          matchesMediaStreamTerminal(mediaTerminal, first.event) &&
          !first.data.trimStart().startsWith("{")
        )
      ) {
        let data: Record<string, unknown> | undefined;
        try {
          data = parseProviderSseObject(first);
        } catch (error) {
          if (!isWasmStreamProvider) throw error;
        }
        logicalError = evaluateErrorRules(upstreamStatus, data, errorRules);
        if (logicalError) {
          providerError = describeFailure?.(data);
          observeResponse(data, first.event, logicalError);
        }
      }
      if (
        !logicalError &&
        first?.data &&
        isWasmStreamProvider &&
        prepared.resolvedProvider.kind === "WASM"
      ) {
        const namedFailure = isNamedStreamFailure(first.event);
        const failureBody = namedFailure ? parseProviderSseObject(first) : undefined;
        if (namedFailure) observeResponse(failureBody, first.event);
        const adaptationStarted = telemetry.routingProcessingStart;
        const result = await requireWasmHooks(prepared.wasmHooks).adaptStreamEvent(
          {
            operation,
            upstream_model: cand.route.upstream_model,
            client_protocol: isConversationalOperation(operation) ? operation : null,
            event: first.event,
            data: first.data,
            state: "",
          },
          { tenantId: billingAccount.id, signal: attempt.signal() },
        );
        telemetry.excludeRoutingProcessing(adaptationStarted);
        wasmPrelude = { event: first.event, data: first.data, result };
        logicalError = wasmProviderError(result);
        if (logicalError) {
          providerError = describeEventFailure?.(first.data) ?? describeFailure?.();
          if (namedFailure) {
            observeResponse(failureBody, first.event, logicalError);
          } else if (first.data.trimStart().startsWith("{")) {
            try {
              observeResponse(parseProviderSseObject(first), first.event, logicalError);
            } catch {
              observeResponse(undefined, first.event, logicalError);
            }
          } else {
            observeResponse(undefined, first.event, logicalError);
          }
        }
      }
    } catch (err) {
      attempt.dispose();
      await upstreamBody?.cancel().catch(() => undefined);
      resources.clearChannelLimit();
      pluginSignal.throwIfAborted();
      const quotaLost = resources.quotaLost(true);
      if (resources.interrupted(true)) {
        channel.release();
        releaseBackups();
        await accounting.finalizeHold("unknown");
        throw resources.admissionError(quotaLost);
      }
      const localFault = localFaultError(err);
      if (localFault) {
        channel.release();
        throw localFault;
      }
      if (attempt.aborted) {
        telemetry.setFailureKind?.("first_content_timeout");
        telemetry.recordAttemptFailure("upstream_timeout");
        deps.metrics.recordUpstreamError(cand.channel.name, "timeout");
        deps.healthCollector?.recordAttemptOutcome({
          channelId: cand.channel.id,
          model: context.request.model.name,
          success: false,
          failureKind: "first_content_timeout",
        });
        context.request.state?.adaptiveRouting?.observeChannel(cand.channel.id, false);
        channel.fail("retryable", undefined, performance.now() - startedAt);
        accounting.noteUnknownAttempt();
        return {
          outcome: "UNKNOWN",
          failureKind: "first_content_timeout",
          error: new GatewayError(
            504,
            "upstream_timeout",
            attempt.reason instanceof Error
              ? attempt.reason.message
              : "Upstream stream prelude timed out",
          ),
        };
      }
      telemetry.setFailureKind?.("stream_interrupted");
      telemetry.recordAttemptFailure("upstream_stream_error");
      deps.metrics.recordUpstreamError(cand.channel.name, "stream_prelude_error");
      deps.healthCollector?.recordAttemptOutcome({
        channelId: cand.channel.id,
        model: context.request.model.name,
        success: false,
        failureKind: "stream_interrupted",
      });
      context.request.state?.adaptiveRouting?.observeChannel(cand.channel.id, false);
      channel.fail("retryable", undefined, performance.now() - startedAt);
      const failure = new GatewayError(
        502,
        "upstream_stream_error",
        "Upstream stream prelude could not be read",
      );
      if (
        retryBeforeStreamOutput &&
        !first &&
        (!(err instanceof ModelError) || err.code === "stream_truncated")
      ) {
        accounting.noteUnknownAttempt();
        return {
          outcome: "UNKNOWN",
          failureKind: "stream_interrupted",
          error: err instanceof ModelError ? err : failure,
        };
      }
      throw failure;
    }
    if (logicalError) {
      const rejection = upstreamRejection(logicalError.retry_kind);
      telemetry.recordAttemptFailure(rejection.code, logicalError.retry_kind, providerError);
      const failureKind = observeLogicalRejection(context, logicalError, rejection.code);
      const outcome = rejectedOutcome(logicalError.execution === "NOT_EXECUTED");
      attempt.dispose();
      await upstreamBody?.cancel().catch(() => undefined);
      resources.clearChannelLimit();
      if (logicalError.retry_kind === "client_error") {
        await accounting.finishFailedRequest();
        throw rejection;
      }
      return { outcome, error: rejection, failureKind, retryAfterMs: logicalError.retry_after_ms };
    }
  }
  return { upstreamBody, wasmPrelude };
}
