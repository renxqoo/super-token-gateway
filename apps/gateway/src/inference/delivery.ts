import { GatewayError } from "@gateway/contracts";
import { confirmedPromptTokens, observedPartitionFloor } from "@gateway/ai";
import type { Usage } from "@gateway/ai/values";
import type { PublicRequestLog } from "../inference-request-log.ts";
import type { InferenceRequest } from "./types.ts";
import type { AttemptContext } from "./attempt/host.ts";
import type { InferenceTelemetry } from "./telemetry.ts";

export function canDeliverPending(context: AttemptContext, usage: Usage | undefined) {
  const { request, prepared, accounting, pricing } = context;
  if (
    !accounting.confirmDelivery ||
    request.operation !== "chat" ||
    prepared.upstreamProtocol !== "chat"
  )
    return false;
  if (!usage) return !request.isStream || !request.includeChatUsage;
  return (
    usage.input_tokens !== undefined &&
    confirmedPromptTokens(usage) === usage.input_tokens &&
    usage.output_tokens !== undefined &&
    usage.output_tokens !== "0" &&
    Object.keys(usage).every((key) =>
      ["input_tokens", "output_tokens", "reasoning_tokens"].includes(key),
    ) &&
    usage.cached_input_tokens === undefined &&
    pricing.missingUsageDimensions(usage).every((dim) => dim === "cached_input_tokens")
  );
}

export function pendingDeliveryEvidence(
  telemetry: InferenceTelemetry,
  attemptId: string,
  usage: Usage,
) {
  const incomplete = usage.input_tokens !== undefined;
  const floor = observedPartitionFloor(usage);
  const reason = incomplete ? "usage_incomplete" : "usage_missing";
  const missing_dimensions = incomplete
    ? ["cached_input_tokens"]
    : ["input_tokens", "cached_input_tokens", "output_tokens"];
  telemetry.observeAttempt({
    reconciliation_reason: reason,
    billing_usage: { status: incomplete ? "incomplete" : "missing", missing_dimensions },
  });
  return [
    reason,
    telemetry.attemptSnapshot(attemptId),
    undefined,
    undefined,
    {
      attempt_id: attemptId,
      missing_dimensions,
      ...(floor && { partition_floor: floor }),
      ...(usage.input_tokens !== undefined && { prompt_tokens: usage.input_tokens }),
      ...(usage.output_tokens !== undefined && { output_tokens: usage.output_tokens }),
      ...(usage.reasoning_tokens !== undefined && { reasoning_tokens: usage.reasoning_tokens }),
    },
  ] as const;
}

export async function trackDelivery(
  request: InferenceRequest,
  attemptId: string,
  log: PublicRequestLog | undefined,
) {
  if (!log) throw new GatewayError(503, "ledger_commit_failed", "Delivery tracking unavailable");
  const { ledger, metrics } = request.deps;
  const sequence = await ledger.pendingDeliverySequence(request.requestId, attemptId);
  log.confirmDelivery = async (completed) => {
    try {
      await ledger.confirmDelivery(
        request.requestId,
        attemptId,
        sequence,
        completed ? "completed" : "failed",
      );
    } catch {
      metrics.ledgerCommitFailures++;
    }
  };
  if (log.deliveryFailed) await log.confirmDelivery(false);
}
