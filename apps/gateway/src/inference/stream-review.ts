import type { Usage } from "@gateway/kernel";
import type { PluginAuditEntry } from "@gateway/ledger";
import { formatProtocolSseError } from "@gateway/protocol";
import type { PlaintextStats } from "@gateway/protocol";
import { createResponsesModeration } from "../responses-moderation.ts";
import type { StreamWriter } from "../stream-relay.ts";
import { createConversationModeration } from "../upstream-stream.ts";
import type { ReviewedOperation } from "../upstream-stream.ts";
import type { StreamResponse } from "./attempt-response.ts";
import { classifyPluginBlock } from "./policy.ts";
import { buildModerationUsageFallback } from "./usage.ts";

export function openStreamReview(
  { context, streamSignal }: StreamResponse,
  operation: ReviewedOperation,
) {
  const {
    request: { deps, requestId, snap, billingAccount, model },
    attempt,
    candidate,
  } = context;
  const steps = candidate.route.plugin_pipeline;
  if (
    steps.length === 0 ||
    (!deps.pluginEngine.hasActiveHook("on_stream_chunk", steps, snap.plugins) &&
      !deps.pluginEngine.hasActiveHook("on_stream_end", steps, snap.plugins))
  )
    return null;
  const openSession = () =>
    deps.pluginEngine.createStreamSession(
      steps,
      snap.plugins,
      {
        request_id: requestId,
        billing_account_id: billingAccount.id,
        model: model.name,
        operation,
      },
      () => attempt.abort(new Error("moderation_blocked")),
      streamSignal,
    );
  if (operation === "responses") return createResponsesModeration(openSession, requestId);
  return {
    ...createConversationModeration(
      operation,
      openSession,
      requestId,
      model.name,
      context.prepared.mergedOverrides.chatReasoningPath,
    ),
    holdTerminal: undefined,
  };
}

type StreamReview = NonNullable<ReturnType<typeof openStreamReview>>;

export async function settleBlockedStream(
  stream: StreamResponse,
  controller: StreamWriter,
  decision: Awaited<ReturnType<StreamReview["finalize"]>>,
  observed: {
    usage: Usage | undefined;
    outputChars: number;
    outputStats: PlaintextStats;
    audit: PluginAuditEntry[];
  },
): Promise<void> {
  const {
    context: {
      request: { deps, state, operation, requestId, billingAccount },
      accounting,
      telemetry,
      candidate,
      customer,
      prepared,
      chars,
      latencyMs,
      observeAttemptSuccess,
    },
    settle,
    markProbeDone,
  } = stream;
  const classified = classifyPluginBlock(
    decision.outcome_kind,
    decision.http_status,
    decision.safe_message,
  );
  if (classified.isContentDecision) telemetry.moderationBlocked();
  const limits = accounting.heldLimits;
  const usage = buildModerationUsageFallback(observed.usage, chars ?? 0, observed.outputChars, {
    preparedBody: prepared.body,
    outputStats: observed.outputStats,
    customerPrice: customer.price,
    supplierPrice: candidate.costPrice,
    customerPricing: state.pricingOf(customer.price),
    supplierPricing: state.pricingOf(candidate.costPrice),
    ...(customer.customerSnapshot ? { customerSnapshot: customer.customerSnapshot } : {}),
    ...(customer.supplierSnapshot ? { supplierSnapshot: customer.supplierSnapshot } : {}),
    authorizedHostedTools: customer.meteredAllowedHostedTools ?? null,
    heldCustomerAtoms: limits.customerAtoms,
    heldSupplierAtoms: limits.supplierAtoms,
  });
  if (usage) {
    const committed = await settle({
      usage,
      plugin_audit: observed.audit,
      charge_policy: classified.isContentDecision ? decision.charge_policy : "PLATFORM_ABSORB",
      moderation_blocked: true,
    });
    if (!classified.isContentDecision)
      deps.metrics.recordPlatformAbsorb(billingAccount.id, committed.supplier_cost_atoms);
  } else {
    await accounting.finalizeHold("unknown");
  }
  markProbeDone();
  observeAttemptSuccess(latencyMs);
  telemetry.emitAccessLog(classified.status, decision.rule_code ?? classified.code);
  await controller.enqueue(
    formatProtocolSseError(
      operation,
      classified.status,
      classified.code,
      classified.message,
      requestId,
      decision.rule_code ? { rule_code: decision.rule_code } : undefined,
    ),
  );
  controller.close();
}
