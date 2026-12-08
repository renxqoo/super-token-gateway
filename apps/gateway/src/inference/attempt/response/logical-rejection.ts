import type { MatchedProviderError } from "@gateway/ai";
import type { RequestFailureKind } from "@gateway/kernel";
import type { AttemptContext } from "../host.ts";
import { classifyRequestFailureKind } from "./http.ts";

export function observeLogicalRejection(
  context: AttemptContext,
  logical: MatchedProviderError,
  code: string,
): RequestFailureKind {
  const {
    request: { deps, model, state },
    candidate,
    channel,
    telemetry,
  } = context;
  const failureKind =
    logical.retry_kind === "retryable"
      ? "logical_stream_error"
      : (classifyRequestFailureKind(code) ?? "logical_stream_error");
  telemetry.setFailureKind?.(failureKind);
  deps.healthCollector?.recordAttemptOutcome({
    channelId: candidate.channel.id,
    model: model.name,
    success: false,
    failureKind,
  });
  if (logical.retry_kind === "client_error") return failureKind;
  state?.adaptiveRouting?.observeChannel(candidate.channel.id, false);
  deps.metrics.recordUpstreamError(candidate.channel.name, `logical_${logical.retry_kind}`);
  if (!(logical.retry_kind === "rate_limit" && context.deferRateLimitCooldown)) {
    channel.fail(logical.retry_kind, logical.retry_after_ms, performance.now() - context.startedAt);
  }
  return failureKind;
}
