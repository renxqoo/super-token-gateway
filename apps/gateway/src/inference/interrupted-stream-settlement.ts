import type { PluginAuditEntry } from "@gateway/ledger";
import type { Usage } from "@gateway/kernel";
import { GatewayError } from "@gateway/contracts";
import { mergeUsageSources } from "@gateway/plugin-engine";
import type { PlaintextStats, StreamTranslator } from "@gateway/protocol";
import type { StreamAliasedUsage } from "../upstream-payload.ts";
import { estimateStreamTokens } from "./stream-tokenizer.ts";
import type { AttemptResponse } from "./attempt-response.ts";
import {
  buildEstimatedStreamUsage,
  buildUsageForOperation,
  streamUsageForSettlement,
  withoutOutputUsage,
} from "./usage.ts";

type StreamBillingEvidence = {
  usage: Usage | undefined;
  finalOutputUsage: boolean;
  outputTokenFloor?: string | undefined;
  validateUsage?: (usage: Usage | undefined) => void;
};

function preferFinalOutput(
  usage: Usage | undefined,
  finalOutputUsage: boolean,
  otherFinalOutput: string | undefined,
): Usage | undefined {
  if (
    !usage ||
    finalOutputUsage ||
    otherFinalOutput === undefined ||
    usage.output_tokens === undefined
  )
    return streamUsageForSettlement(usage, finalOutputUsage);
  if (BigInt(usage.output_tokens) > BigInt(otherFinalOutput))
    throw new GatewayError(
      502,
      "usage_alias_conflict",
      "Final usage is below observed output usage",
    );
  return withoutOutputUsage(usage);
}

export function readStreamBillingEvidence(
  translator: StreamTranslator,
  aliases: StreamAliasedUsage | undefined,
): StreamBillingEvidence {
  const native = translator.settlementEvidence;
  const nativeFinal =
    native.finality !== undefined && aliases?.latestFinalOutput?.source !== "alias";
  const aliasesFinal = Boolean(
    (aliases?.finalOutputUsage && aliases.latestFinalOutput?.source !== "native") ||
    (translator.source === "chat" &&
      translator.terminal &&
      native.finality !== "explicit" &&
      aliases?.inlineChatOutputUsage),
  );
  if (aliasesFinal && aliases?.usage?.output_tokens === "0" && translator.observedOutput.chunks > 0)
    throw new GatewayError(
      502,
      "usage_alias_conflict",
      "Final zero alias usage conflicts with streamed output",
    );
  const usage = mergeUsageSources(
    preferFinalOutput(
      native.usage,
      nativeFinal,
      aliasesFinal ? aliases?.usage?.output_tokens : undefined,
    ),
    preferFinalOutput(
      aliases?.usage,
      aliasesFinal,
      nativeFinal ? native.usage?.output_tokens : undefined,
    ),
  );
  const finalOutputUsage = nativeFinal || aliasesFinal;
  const validateUsage = (usage: Usage | undefined) => translator.assertUsageTotal(usage);
  validateUsage(usage && !finalOutputUsage ? withoutOutputUsage(usage) : usage);
  return { usage, finalOutputUsage, validateUsage, outputTokenFloor: native.outputTokenFloor };
}

export async function resolveStreamUsage(
  context: AttemptResponse,
  {
    usage: observedUsage,
    finalOutputUsage,
    validateUsage,
    outputTokenFloor,
  }: StreamBillingEvidence,
  outputStats: PlaintextStats,
  streamCompleted: boolean,
): Promise<{ usage: Usage; estimated: boolean; audit?: PluginAuditEntry } | null> {
  const {
    request: { deps, state, operation },
    accounting,
    candidate,
    customer,
    prepared,
    chars,
  } = context;
  const pendingEstimate = candidate.route.adapter_overrides?.tokenizer
    ? estimateStreamTokens(context, outputStats, observedUsage, finalOutputUsage, streamCompleted)
    : undefined;
  const tokenizer = pendingEstimate ? await pendingEstimate : undefined;
  if (streamCompleted) {
    const exactObservedUsage =
      observedUsage && !finalOutputUsage ? withoutOutputUsage(observedUsage) : observedUsage;
    const usage = buildUsageForOperation(
      operation,
      customer.price,
      candidate.costPrice,
      exactObservedUsage,
      undefined,
      undefined,
      customer.customerSnapshot,
      customer.supplierSnapshot,
      customer.meteredAllowedHostedTools,
    );
    if (usage) {
      validateUsage?.(usage);
      return { usage, estimated: false };
    }
    if (deps.config.streamEstimatedSettlement === false) return null;
  }
  const limits = accounting.heldLimits;
  const result = buildEstimatedStreamUsage({
    operation,
    customerPrice: customer.price,
    supplierPrice: candidate.costPrice,
    customerPricing: state.pricingOf(customer.price),
    supplierPricing: state.pricingOf(candidate.costPrice),
    ...(customer.customerSnapshot ? { customerSnapshot: customer.customerSnapshot } : {}),
    ...(customer.supplierSnapshot ? { supplierSnapshot: customer.supplierSnapshot } : {}),
    authorizedHostedTools: customer.meteredAllowedHostedTools ?? null,
    observedUsage,
    outputTokenFloor,
    preparedBody: prepared.body,
    inputChars: chars,
    outputStats,
    ...(tokenizer ? { tokenizerEstimate: tokenizer.counts } : {}),
    streamCompleted,
    finalOutputUsage,
    allowEstimation: deps.config.streamEstimatedSettlement !== false,
    heldCustomerAtoms: limits.customerAtoms,
    heldSupplierAtoms: limits.supplierAtoms,
  });
  if (result) validateUsage?.(result.usage);
  return result?.estimated && tokenizer ? { ...result, audit: tokenizer.audit } : result;
}

export async function settleInterruptedStream(
  context: AttemptResponse,
  readEvidence: () => StreamBillingEvidence,
  outputStats: PlaintextStats,
): Promise<boolean> {
  const { accounting, resources, pluginSignal, telemetry } = context;
  if (accounting.isSettled) return true;
  if (pluginSignal.aborted || resources.serverInterrupted(true)) return false;
  try {
    const evidence = readEvidence();
    const result = await resolveStreamUsage(context, evidence, outputStats, false);
    if (!result || resources.serverInterrupted(true)) return false;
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
