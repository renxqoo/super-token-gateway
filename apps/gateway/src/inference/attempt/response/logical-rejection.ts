import type { MatchedProviderError } from "@gateway/ai";
import type { RequestFailureKind } from "@gateway/kernel";
import type { AttemptContext } from "../host.ts";
import { recordHardRejection } from "../quarantine.ts";
import { classifyRequestFailureKind } from "./http.ts";

export async function observeLogicalRejection(
  context: AttemptContext,
  logical: MatchedProviderError,
  code: string,
): Promise<RequestFailureKind> {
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
  const latency = performance.now() - context.startedAt;
  const quarantine = recordHardRejection(
    context,
    candidate.channel,
    logical.retry_kind,
    logical.health_scope,
    undefined,
    latency,
  );
  if (quarantine) {
    await quarantine;
  } else if (
    logical.retry_kind !== "model_unavailable" &&
    !(logical.retry_kind === "rate_limit" && context.deferRateLimitCooldown)
  ) {
    channel.fail(logical.retry_kind, logical.retry_after_ms, latency);
  }
  return failureKind;
}
