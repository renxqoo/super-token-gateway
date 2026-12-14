import { canDeliverPending } from "../../delivery.ts";
import type { EstimatedTokenDimension, PluginAuditEntry } from "@gateway/ledger";
import type { Usage } from "@gateway/ai/values";
import {
  streamUsageForSettlement,
  withoutOutputUsage,
  type PlaintextStats,
  type StreamBillingEvidence,
} from "@gateway/ai";
import { estimateStreamTokens } from "./stream-tokenizer.ts";
import type { AttemptContext } from "../host.ts";

export function estimatedTokenDimensions(usage: Usage, observed: Usage | undefined) {
  const candidates: EstimatedTokenDimension[] = ["input_tokens", "output_tokens"];
  return candidates.filter(
    (dimension) => usage[dimension] !== undefined && observed?.[dimension] === undefined,
  );
}

export async function resolveConversationUsage(
  context: AttemptContext,
  evidence: StreamBillingEvidence,
  outputStats: PlaintextStats,
  streamCompleted: boolean,
): Promise<{
  usage: Usage;
  estimated: boolean;
  pendingUsage?: boolean;
  estimatedDimensions?: EstimatedTokenDimension[];
  audit?: PluginAuditEntry;
} | null> {
  const {
    request: { deps },
    accounting,
    candidate,
    pricing,
    chars,
  } = context;
  const {
    usage: observedUsage,
    finalOutputUsage,
    requiresReportedOutput,
    validateUsage,
    outputTokenFloor,
  } = evidence;
  const allowEstimation =
    deps.config.streamEstimatedSettlement !== false && !requiresReportedOutput;
  const violation =
    (streamCompleted || evidence.finalInputUsage) && pricing.observeBoundUsage?.(observedUsage);
  if (violation) await violation;
  const pendingEstimate =
    !pricing.observeBoundUsage && candidate.route.adapter_overrides?.tokenizer
      ? estimateStreamTokens(context, outputStats, evidence, streamCompleted)
      : undefined;
  const tokenizer = pendingEstimate ? await pendingEstimate : undefined;
  if (streamCompleted) {
    const exactObservedUsage =
      observedUsage && !finalOutputUsage ? withoutOutputUsage(observedUsage) : observedUsage;
    const usage = pricing.usageForOperation(exactObservedUsage, undefined, undefined);
    if (usage) {
      validateUsage?.(usage);
      return { usage, estimated: false };
    }
    if (
      context.request.isStream &&
      evidence.canOmitChatUsage &&
      (finalOutputUsage || !observedUsage) &&
      canDeliverPending(context, observedUsage)
    )
      return { usage: observedUsage ?? {}, estimated: false, pendingUsage: true };
    if (!allowEstimation) return null;
  }
  const limits = accounting.heldLimits;
  const result = pricing.estimatedStreamUsage({
    observedUsage,
    outputTokenFloor,
    inputChars: chars,
    outputStats,
    ...(tokenizer ? { tokenizerEstimate: tokenizer.counts } : {}),
    streamCompleted,
    finalOutputUsage,
    allowEstimation,
    heldCustomerAtoms: limits.customerAtoms,
    heldSupplierAtoms: limits.supplierAtoms,
  });
  if (result) validateUsage?.(result.usage);
  if (!result?.estimated) return result;
  return {
    ...result,
    estimatedDimensions: estimatedTokenDimensions(
      result.usage,
      streamUsageForSettlement(observedUsage, finalOutputUsage, streamCompleted),
    ),
    ...(tokenizer ? { audit: tokenizer.audit } : {}),
  };
}

export function deliveredPlaintext(
  observed: PlaintextStats,
  delivered: PlaintextStats,
): PlaintextStats {
  return observed.chunks === delivered.chunks ? observed : delivered;
}

export function snapshotPlaintext({
  asciiChars,
  nonAsciiChars,
  chunks,
}: PlaintextStats): PlaintextStats {
  return { asciiChars, nonAsciiChars, chunks };
}

export async function settleInterruptedStream(
  context: AttemptContext,
  readEvidence: () => StreamBillingEvidence,
  outputStats: PlaintextStats,
): Promise<boolean> {
  const { accounting, resources, pluginSignal, telemetry } = context;
  if (accounting.isSettled) return true;
  if (pluginSignal.aborted || resources.serverInterrupted(true)) return false;
  try {
    const evidence = readEvidence();
    const result = await resolveConversationUsage(context, evidence, outputStats, false);
    if (!result || resources.serverInterrupted(true)) return false;
    telemetry.observeAttempt({
      billing_usage: {
        status: "complete",
        ...(!evidence.finalOutputUsage && { partial_observation: true as const }),
        ...(result.estimatedDimensions && { estimated_dimensions: result.estimatedDimensions }),
        source: result.estimated
          ? "estimated"
          : evidence.finalOutputUsage
            ? "observed"
            : "observed_partial",
      },
    });
    await context.settle({
      usage: result.usage,
      plugin_audit: result.audit
        ? [...context.preRequestAudit, result.audit]
        : context.preRequestAudit,
      charge_policy: "CHARGE_CUSTOMER",
      moderation_blocked: false,
      allowAfterClientAbort: true,
    });
    if (result.estimated) telemetry.noteEstimatedUsage();
    else if (!evidence.finalOutputUsage) telemetry.noteObservedPartialUsage();
    return true;
  } catch {
    return false;
  }
}
