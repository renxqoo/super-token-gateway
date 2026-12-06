import { ModelError, isConversationalOperation } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import type { Protocol } from "@gateway/ai/values";
import {
  evaluateErrorRules,
  isNamedStreamFailure,
  matchesMediaStreamTerminal,
  type MatchedProviderError,
  parseProviderJson,
  requireWasmHooks,
  type SSEEvent,
  type WasmProviderStreamOutput,
  wasmProviderError,
} from "@gateway/ai";
import { peekStream } from "../stream-relay.ts";
import { upstreamRejection } from "./http.ts";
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
  const needsPrelude =
    (retryBeforeStreamOutput || isWasmStreamProvider || checksProviderError) &&
    (isUpstreamSse || prepared.streamFraming.binary);
  if (fastResult.fast && isUpstreamSse && !prepared.streamFraming.binary && !needsPrelude) {
    return { upstreamBody: null, fastSseBody: fastResult.body, wasmPrelude: undefined };
  }
  let upstreamBody: ReadableStream<Uint8Array> | null = fastResult.fast
    ? new Response(fastResult.body as BodyInit).body
    : upstreamResp!.body;
  let wasmPrelude: WasmPrelude | undefined;
  if (needsPrelude && (upstreamBody || retryBeforeStreamOutput)) {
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
            const frame = events.find(
              (event) =>
                event.data !== "" ||
                isNamedStreamFailure(event.event) ||
                matchesMediaStreamTerminal(mediaTerminal, event.event),
            );
            if (!frame && framingError) throw framingError;
            return frame;
          },
          attempt.signal(),
        );
        upstreamBody = peeked.body;
        first = peeked.found;
      }
      if (retryBeforeStreamOutput && !first) {
        throw new GatewayError(
          502,
          "stream_truncated",
          "Upstream ended before sending a stream frame",
        );
      }
      if (first?.data && isWasmStreamProvider && prepared.resolvedProvider.kind === "WASM") {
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
          try {
            observeResponse(
              parseProviderJson(first.data) as Record<string, unknown>,
              first.event,
              logicalError,
            );
          } catch {
            observeResponse(undefined, first.event, logicalError);
          }
        }
      } else if (
        checksProviderError &&
        first?.data &&
        first.data !== "[DONE]" &&
        !(
          matchesMediaStreamTerminal(mediaTerminal, first.event) &&
          !first.data.trimStart().startsWith("{")
        )
      ) {
        const data = parseProviderJson(first.data);
        logicalError = evaluateErrorRules(upstreamStatus, data, errorRules);
        if (logicalError) {
          providerError = describeFailure?.(data);
          observeResponse(data as Record<string, unknown>, first.event, logicalError);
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
        telemetry.recordAttemptFailure("upstream_timeout");
        deps.metrics.recordUpstreamError(cand.channel.name, "timeout");
        channel.fail("retryable", undefined, performance.now() - startedAt);
        accounting.noteUnknownAttempt();
        return {
          outcome: "UNKNOWN",
          error: new GatewayError(
            504,
            "upstream_timeout",
            attempt.reason instanceof Error
              ? attempt.reason.message
              : "Upstream stream prelude timed out",
          ),
        };
      }
      telemetry.recordAttemptFailure("upstream_stream_error");
      deps.metrics.recordUpstreamError(cand.channel.name, "stream_prelude_error");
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
        return { outcome: "UNKNOWN", error: err instanceof ModelError ? err : failure };
      }
      throw failure;
    }
    if (logicalError) {
      telemetry.recordAttemptFailure(
        `logical_${logicalError.retry_kind}`,
        logicalError.retry_kind,
        providerError,
      );
      const outcome = rejectedOutcome(logicalError.execution === "NOT_EXECUTED");
      attempt.dispose();
      await upstreamBody?.cancel().catch(() => undefined);
      resources.clearChannelLimit();
      if (logicalError.retry_kind === "client_error") {
        await accounting.finishFailedRequest();
        throw upstreamRejection(logicalError, "Upstream rejected the request");
      }
      deps.metrics.recordUpstreamError(cand.channel.name, `logical_${logicalError.retry_kind}`);
      channel.fail(
        logicalError.retry_kind,
        logicalError.retry_after_ms,
        performance.now() - startedAt,
      );
      return {
        outcome,
        error: upstreamRejection(logicalError, "Upstream stream rejected the request"),
      };
    }
  }
  return { upstreamBody, wasmPrelude };
}
