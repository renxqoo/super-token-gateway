import type { PluginAuditEntry } from "@gateway/ledger";
import type { Usage } from "@gateway/ai/values";
import { withoutOutputUsage, type PlaintextStats, type StreamBillingEvidence } from "@gateway/ai";
import { estimateStreamTokens } from "./stream-tokenizer.ts";
import type { AttemptContext } from "../host.ts";

export async function resolveConversationUsage(
  context: AttemptContext,
  {
    usage: observedUsage,
    finalOutputUsage,
    requiresReportedOutput,
    validateUsage,
    outputTokenFloor,
  }: StreamBillingEvidence,
  outputStats: PlaintextStats,
  streamCompleted: boolean,
): Promise<{ usage: Usage; estimated: boolean; audit?: PluginAuditEntry } | null> {
  const {
    request: { deps },
    accounting,
    candidate,
    pricing,
    prepared,
    chars,
  } = context;
  const allowEstimation =
    deps.config.streamEstimatedSettlement !== false && !requiresReportedOutput;
  const pendingEstimate = candidate.route.adapter_overrides?.tokenizer
    ? estimateStreamTokens(context, outputStats, observedUsage, finalOutputUsage, streamCompleted)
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
    if (!allowEstimation) return null;
  }
  const limits = accounting.heldLimits;
  const input = prepared.inputTokenEstimate;
  const result = pricing.estimatedStreamUsage({
    observedUsage,
    outputTokenFloor,
    preparedBody: prepared.body,
    inputChars: chars,
    allowInputEstimation: prepared.textInputCanBeEstimated === true,
    ...(streamCompleted &&
      input?.mediaEstimateTokens === 0 && {
        visibleInputTokens: input.visibleTokens,
      }),
    outputStats,
    ...(tokenizer ? { tokenizerEstimate: tokenizer.counts } : {}),
    streamCompleted,
    finalOutputUsage,
    allowEstimation,
    heldCustomerAtoms: limits.customerAtoms,
    heldSupplierAtoms: limits.supplierAtoms,
  });
  if (result) validateUsage?.(result.usage);
  return result?.estimated && tokenizer ? { ...result, audit: tokenizer.audit } : result;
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
