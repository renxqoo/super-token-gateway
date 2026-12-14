import { estimatedTokenDimensions } from "./stream-settlement.ts";
import type { Usage } from "@gateway/ai/values";
import type { PluginAuditEntry } from "@gateway/ledger";
import {
  createStreamTextReview,
  formatProtocolSseError,
  type PlaintextStats,
  type ReviewedOperation,
} from "@gateway/ai";
import type { StreamWriter } from "../stream-relay.ts";
import type { RelayedStreamAttempt, StreamAttempt } from "./stream-attempt.ts";
import { classifyPluginBlock } from "./http.ts";

export function openStreamReview(
  { context, signal }: RelayedStreamAttempt,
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
      signal,
    );
  return createStreamTextReview(operation, openSession, {
    requestId,
    model: model.name,
    reasoningPath: context.prepared.mergedOverrides.chatReasoningPath,
  });
}

type StreamReview = NonNullable<ReturnType<typeof openStreamReview>>;

export async function settleBlockedStream(
  stream: StreamAttempt,
  controller: StreamWriter,
  decision: Awaited<ReturnType<StreamReview["finalize"]>>,
  observed: {
    usage: Usage | undefined;
    requiresReportedOutput?: boolean | undefined;
    finalOutputUsage: boolean;
    outputChars: number;
    outputStats: PlaintextStats;
    audit: PluginAuditEntry[];
  },
): Promise<void> {
  const {
    context: {
      request: { deps, operation, requestId, billingAccount },
      accounting,
      telemetry,
      pricing,
      chars,
    },
  } = stream;
  const classified = classifyPluginBlock(
    decision.outcome_kind,
    decision.http_status,
    decision.safe_message,
  );
  if (classified.isContentDecision) telemetry.moderationBlocked();
  const limits = accounting.heldLimits;
  const usage = observed.requiresReportedOutput
    ? null
    : pricing.moderationFallback(observed.usage, chars ?? 0, observed.outputChars, {
        finalOutputUsage: observed.finalOutputUsage,
        outputStats: observed.outputStats,
        heldCustomerAtoms: limits.customerAtoms,
        heldSupplierAtoms: limits.supplierAtoms,
      });
  if (usage) {
    const estimatedDimensions = estimatedTokenDimensions(usage, observed.usage);
    telemetry.observeAttempt({
      billing_usage: {
        status: "complete",
        source: estimatedDimensions.length ? "estimated" : "observed_partial",
        estimated_dimensions: estimatedDimensions,
        partial_observation: true,
      },
    });
    const committed = await stream.settle({
      usage,
      plugin_audit: observed.audit,
      charge_policy: classified.isContentDecision ? decision.charge_policy : "PLATFORM_ABSORB",
      moderation_blocked: true,
    });
    if (committed && !classified.isContentDecision)
      deps.metrics.recordPlatformAbsorb(billingAccount.id, committed.supplier_cost_atoms);
  } else {
    telemetry.observeAttempt({
      billing_usage: {
        status: observed.usage ? "incomplete" : "missing",
        ...(observed.usage && {
          missing_dimensions: pricing.missingUsageDimensions(observed.usage),
        }),
      },
    });
    await accounting.finalizeHold("unknown");
  }
  stream.succeed();
  try {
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
    telemetry.noteClientTerminalError(classified.code);
    controller.close();
  } finally {
    stream.emitTerminal(classified.status, decision.rule_code ?? classified.code);
  }
}
