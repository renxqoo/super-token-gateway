import { ModelError, isConversationalOperation, type Protocol } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import type { RequestFailureKind } from "@gateway/kernel";
import {
  evaluateErrorRules,
  isNamedStreamFailure,
  matchesMediaStreamTerminal,
  parseProviderSseObject,
  type SSEEvent,
  UpstreamStreamError,
} from "@gateway/ai";
import { peekStream } from "../stream-relay.ts";
import { upstreamRejection } from "./http.ts";
import type { AttemptContext, RetryAttempt } from "../host.ts";
import { localFaultError } from "../outcome.ts";
import {
  readConversationOpening,
  StreamOpeningRejection,
  type ConversationOpening,
} from "./conversation-opening.ts";

export async function inspectStreamPrelude(
  context: AttemptContext,
  wasm: boolean,
  tracedUpstreamProtocol: Protocol | null,
  retryBeforeStreamOutput = false,
  firstContentDeadlineRequired = false,
): Promise<
  | {
      upstreamBody: ReadableStream<Uint8Array> | null;
      fastSseBody?: Uint8Array;
      opening?: ConversationOpening;
    }
  | RetryAttempt
> {
  const {
    request: { deps, operation, model },
    resources,
    telemetry,
    accounting,
    candidate,
    prepared,
    attempt,
    pluginSignal,
    fastResult,
    upstreamResp,
    isUpstreamSse,
    startedAt,
    upstreamStatus,
    describeFailure,
    observeResponse,
    releaseBackups,
    channel,
    rejectedOutcome,
  } = context;
  const conversation = isConversationalOperation(operation);
  const waitForContent = conversation && (retryBeforeStreamOutput || firstContentDeadlineRequired);
  const { error_rules: errorRules, media_stream_terminal: mediaTerminal } =
    prepared.mergedOverrides;
  const checksProviderError = errorRules.some((rule) =>
    (rule.when_http_status ?? [200]).includes(upstreamStatus),
  );
  const fastSseBody =
    fastResult.fast && isUpstreamSse && !prepared.streamFraming.binary
      ? fastResult.body
      : undefined;
  const needsPrelude =
    (waitForContent || retryBeforeStreamOutput || wasm || checksProviderError) &&
    (isUpstreamSse || prepared.streamFraming.binary);
  let upstreamBody: ReadableStream<Uint8Array> | null = fastResult.fast
    ? fastSseBody === undefined || (needsPrelude && !conversation)
      ? new Response(fastResult.body as BodyInit).body
      : null
    : upstreamResp!.body;
  if (!needsPrelude) return { upstreamBody, ...(fastSseBody !== undefined && { fastSseBody }) };

  telemetry.setStage("stream_prelude");
  try {
    if (conversation) {
      const opening = await readConversationOpening(
        context,
        operation,
        waitForContent,
        checksProviderError,
        upstreamBody,
        fastSseBody,
      );
      return { upstreamBody: null, opening, ...(fastSseBody !== undefined && { fastSseBody }) };
    }
    if (upstreamBody) {
      const decoder = prepared.streamFraming.createDecoder();
      const peeked = await peekStream(
        upstreamBody,
        (chunk): SSEEvent | undefined => {
          const { events, error } = decoder.read(chunk);
          telemetry.requestTrace?.observeUpstream(events, tracedUpstreamProtocol);
          const frame = events.find(
            (event) =>
              event.data !== "" ||
              isNamedStreamFailure(event.event) ||
              matchesMediaStreamTerminal(mediaTerminal, event.event),
          );
          if (!frame && error) throw error;
          return frame;
        },
        attempt.signal(),
      );
      upstreamBody = peeked.body;
      const first = peeked.found;
      if (first) {
        if (
          checksProviderError &&
          first.data &&
          first.data !== "[DONE]" &&
          !(
            matchesMediaStreamTerminal(mediaTerminal, first.event) &&
            !first.data.trimStart().startsWith("{")
          )
        ) {
          const data = parseProviderSseObject(first);
          const error = evaluateErrorRules(upstreamStatus, data, errorRules);
          if (error) {
            observeResponse(data, first.event, error);
            throw new StreamOpeningRejection(
              new UpstreamStreamError(error, "Upstream stream reported error"),
              describeFailure?.(data),
            );
          }
        }
        return { upstreamBody };
      }
    }
    if (!retryBeforeStreamOutput) return { upstreamBody };
    throw new GatewayError(502, "stream_truncated", "Upstream ended before sending a stream frame");
  } catch (error) {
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
    const localFault = localFaultError(error);
    if (localFault) {
      channel.release();
      throw localFault;
    }
    const latency = performance.now() - startedAt;
    if (attempt.aborted) {
      telemetry.setFailureKind?.("first_content_timeout");
      telemetry.recordAttemptFailure("upstream_timeout");
      deps.metrics.recordUpstreamError(candidate.channel.name, "timeout");
      deps.healthCollector?.recordAttemptOutcome({
        channelId: candidate.channel.id,
        model: model.name,
        success: false,
        failureKind: "first_content_timeout",
      });
      if (firstContentDeadlineRequired) channel.release();
      else {
        context.request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
        channel.fail("retryable", undefined, latency);
      }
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
    if (error instanceof StreamOpeningRejection) {
      const rule = error.provider;
      const rejection = upstreamRejection(rule.retry_kind);
      const healthFailureKind: RequestFailureKind =
        rule.retry_kind === "rate_limit"
          ? "rate_limited_429"
          : rule.retry_kind === "auth_error"
            ? "auth_error"
            : rule.retry_kind === "client_error"
              ? "client_error"
              : "logical_stream_error";
      telemetry.setFailureKind?.(healthFailureKind);
      telemetry.recordAttemptFailure(rejection.code, rule.retry_kind, error.detail);
      deps.healthCollector?.recordAttemptOutcome({
        channelId: candidate.channel.id,
        model: model.name,
        success: false,
        failureKind: healthFailureKind,
      });
      const outcome = rejectedOutcome(rule.execution === "NOT_EXECUTED");
      if (rule.retry_kind === "client_error") {
        channel.release();
        releaseBackups();
        await accounting.finishFailedRequest();
        throw rejection;
      }
      deps.metrics.recordUpstreamError(candidate.channel.name, `logical_${rule.retry_kind}`);
      context.request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
      channel.fail(rule.retry_kind, rule.retry_after_ms, latency);
      return { outcome, error: rejection, failureKind: healthFailureKind };
    }
    telemetry.setFailureKind?.("stream_interrupted");
    telemetry.recordAttemptFailure("upstream_stream_error");
    deps.metrics.recordUpstreamError(candidate.channel.name, "stream_prelude_error");
    deps.healthCollector?.recordAttemptOutcome({
      channelId: candidate.channel.id,
      model: model.name,
      success: false,
      failureKind: "stream_interrupted",
    });
    context.request.state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
    channel.fail("retryable", undefined, latency);
    const failure =
      error instanceof ModelError
        ? error
        : new GatewayError(
            502,
            "upstream_stream_error",
            "Upstream stream prelude could not be read",
          );
    if (waitForContent || retryBeforeStreamOutput) {
      accounting.noteUnknownAttempt();
      return { outcome: "UNKNOWN", failureKind: "stream_interrupted", error: failure };
    }
    throw failure;
  }
}
