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
  SSEParser,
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
import { hasAdaptedStreamContent, openProviderStream } from "./provider-stream.ts";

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
      wasmPrelude: WasmPrelude[] | undefined;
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
  const wasmPrelude: WasmPrelude[] = [];
  if (needsPrelude && (upstreamBody || waitForFirstContent)) {
    telemetry.setStage("stream_prelude");
    const decoder = prepared.streamFraming.createDecoder();
    const clientProtocol = isConversationalOperation(operation) ? operation : null;
    const reasoningPath = prepared.mergedOverrides.chatReasoningPath;
    const conversion =
      !isWasmStreamProvider &&
      clientProtocol &&
      tracedUpstreamProtocol &&
      tracedUpstreamProtocol !== clientProtocol
        ? {
            stream: openProviderStream(context, clientProtocol, false, false),
            output: new SSEParser(),
          }
        : undefined;
    const observed: {
      logicalError: MatchedProviderError | null;
      providerError?: ProviderErrorDetail | undefined;
    } = { logicalError: null };
    let first: SSEEvent | undefined;
    let wasmState = "";
    let remainingWasmBytes = 1024 * 1024;

    function checkRule(frame: SSEEvent, tolerateNonJson: boolean): boolean {
      if (
        !checksProviderError ||
        !frame.data ||
        frame.data === "[DONE]" ||
        (matchesMediaStreamTerminal(mediaTerminal, frame.event) &&
          !frame.data.trimStart().startsWith("{"))
      )
        return false;
      let data: Record<string, unknown> | undefined;
      try {
        data = parseProviderSseObject(frame);
      } catch (error) {
        if (!tolerateNonJson) throw error;
      }
      const match = evaluateErrorRules(upstreamStatus, data, errorRules);
      if (!match) return false;
      observed.logicalError = match;
      observed.providerError = describeFailure?.(data);
      observeResponse(data, frame.event, match);
      return true;
    }

    async function inspectWasmEvents(events: SSEEvent[]): Promise<SSEEvent | undefined> {
      const hooks = requireWasmHooks(prepared.wasmHooks);
      for (const event of events) {
        const namedFailure = isNamedStreamFailure(event.event);
        if (!event.data) {
          if (namedFailure) return event;
          continue;
        }
        if (checkRule(event, true)) return event;
        const failureBody = namedFailure ? parseProviderSseObject(event) : undefined;
        if (namedFailure) observeResponse(failureBody, event.event);
        const adaptationStarted = telemetry.routingProcessingStart;
        const result = await hooks.adaptStreamEvent(
          {
            operation,
            upstream_model: cand.route.upstream_model,
            client_protocol: clientProtocol,
            event: event.event,
            data: event.data,
            state: wasmState,
          },
          { tenantId: billingAccount.id, signal: attempt.signal() },
        );
        telemetry.excludeRoutingProcessing(adaptationStarted);
        const match = wasmProviderError(result);
        if (match) {
          observed.logicalError = match;
          observed.providerError = describeEventFailure?.(event.data) ?? describeFailure?.();
          let data = failureBody;
          if (!namedFailure && event.data.trimStart().startsWith("{")) {
            try {
              data = parseProviderSseObject(event);
            } catch {
              data = undefined;
            }
          }
          observeResponse(data, event.event, match);
          return event;
        }
        wasmPrelude.push({ event: event.event, data: event.data, result });
        if (result.state !== undefined) wasmState = result.state;
        if (
          namedFailure ||
          result.done ||
          (clientProtocol &&
            result.chunks?.some((body) =>
              hasAdaptedStreamContent(body, clientProtocol, reasoningPath),
            ))
        )
          return event;
        remainingWasmBytes -= Buffer.byteLength(JSON.stringify(result));
        if (remainingWasmBytes < 0) {
          throw new GatewayError(
            502,
            "upstream_stream_error",
            "Provider stream prelude exceeds limit",
          );
        }
      }
      return undefined;
    }

    try {
      if (upstreamBody) {
        const peeked = await peekStream(
          upstreamBody,
          (chunk, final): SSEEvent | undefined | Promise<SSEEvent | undefined> => {
            const { events, error: framingError } = decoder.read(chunk, final);
            telemetry.requestTrace?.observeUpstream(events, tracedUpstreamProtocol);
            context.observePreludeCorrelation?.(events);
            if (isWasmStreamProvider) {
              return inspectWasmEvents(events).then((frame) => {
                if (!frame && framingError) throw framingError;
                return frame;
              });
            }
            const frame = events.find((event) => {
              if (
                isNamedStreamFailure(event.event) ||
                matchesMediaStreamTerminal(mediaTerminal, event.event)
              )
                return true;
              if (!event.data) return false;
              if (event.data === "[DONE]" || !tracedUpstreamProtocol) return true;
              if (checksProviderError && event.data.trimStart().startsWith("{")) {
                try {
                  const parsed = parseProviderJson(event.data);
                  if (evaluateErrorRules(upstreamStatus, parsed, errorRules)) return true;
                } catch {
                  return true;
                }
              }
              if (conversion && clientProtocol) {
                try {
                  const frame = conversion.stream.consume(event, false);
                  return (
                    frame.terminal ||
                    (!conversion.stream.holdTerminal &&
                      frame.chunks.some((chunk) =>
                        conversion.output
                          .feed(chunk)
                          .some((output) => hasSseSubstantiveContent(output, clientProtocol)),
                      ))
                  );
                } catch {
                  return true;
                }
              }
              return hasSseSubstantiveContent(event, tracedUpstreamProtocol, {
                includeCompletion: true,
                chatReasoningPath: reasoningPath,
              });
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
      if (!isWasmStreamProvider && first) checkRule(first, false);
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
    const { logicalError, providerError } = observed;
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
  return { upstreamBody, wasmPrelude: wasmPrelude.length ? wasmPrelude : undefined };
}
