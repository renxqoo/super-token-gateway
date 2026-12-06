import { ModelError, isConversationalOperation } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import {
  prepareUpstreamRequest,
  providerReconciliationId,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import { executeAttempt } from "./attempt/execute.ts";
import { getHeaderValue } from "./attempt/response/http.ts";
import type { RetryAttempt } from "./attempt/host.ts";
import { openChannelOutcome } from "./channel-outcome.ts";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import type { InferenceAccounting } from "./accounting.ts";
import type { InferenceRoutes } from "./candidates.ts";
import {
  allowsFallback,
  rejectedAttemptOutcome,
  supplierReconciliation,
} from "./failover-policy.ts";
import { createAttemptPricing, createResponseDiagnostics, gatewayModelTransport } from "./ai.ts";
import type { RouteInput, RouteOutputAdmission } from "./policy.ts";
import type { InferenceResources } from "./resources.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceRequest } from "./types.ts";
import {
  isRouteCompatibilityError,
  type DispatchReservation,
  type UpstreamPreparation,
} from "./upstream-attempt.ts";

export async function dispatchInferenceAttempt(
  request: InferenceRequest,
  resources: InferenceResources,
  telemetry: InferenceTelemetry,
  accounting: InferenceAccounting,
  routes: InferenceRoutes,
  reservation: DispatchReservation,
  preparation: UpstreamPreparation,
  output: RouteOutputAdmission,
  options: {
    cursor: number;
    attemptId: string;
    attemptNumber: number;
    hasModelFallback: boolean;
    hasNextAttempt: boolean;
    attemptTimeoutMs: number;
    baseAttemptTimeoutMs: number;
    preparedAttempt: UpstreamRequestPlan | null;
    attemptInput: RouteInput;
    candBilling: EffectiveCustomerPrice;
    outputBound?: number;
  },
): Promise<Response | RetryAttempt> {
  const { deps, operation, isMultipartOp, routing } = request;
  const { requireExecutionEvidence } = routing.failover;
  const {
    cursor,
    attemptId: activeAttemptId,
    attemptNumber,
    attemptTimeoutMs,
    baseAttemptTimeoutMs,
    preparedAttempt,
    attemptInput,
    candBilling,
  } = options;
  const {
    body: attemptBody,
    measurement,
    chars,
    pluginSignal,
    audit: preRequestAudit,
  } = attemptInput;
  const entry = routes.selected[cursor]!;
  const cand = entry.route;
  const hasBackup = cursor + 1 < routes.selected.length || options.hasModelFallback;
  const singleRoute = routes.selected.length === 1 && !options.hasModelFallback;
  const releaseBackups = () => routes.releaseUnusedProbes(cursor + 1);
  const { upstreamOptions } = preparation;
  const { admitOutputPolicy, rejectOutputPolicy } = output;
  const attempt = resources.startAttempt(pluginSignal, attemptTimeoutMs);
  const startedAt = performance.now();
  telemetry.beginAttempt(
    cand.channel.name,
    cand.route.id,
    activeAttemptId,
    attemptNumber,
    startedAt,
    reservation.timing,
  );
  telemetry.observeAttempt({ upstream_model: cand.route.upstream_model });
  const { providerIdHeader, requiresEvidence } = supplierReconciliation(cand);
  const rejectedOutcome = (notExecuted = false) => {
    const outcome = rejectedAttemptOutcome(
      notExecuted,
      requireExecutionEvidence || requiresEvidence || resources.videoAdmissionRetained,
    );
    if (outcome === "UNKNOWN") accounting.noteUnknownAttempt();
    else accounting.noteRejectedAttempt();
    return outcome;
  };
  const { channel, holdChannel, recordDialFailure } = openChannelOutcome(
    deps.router,
    routes,
    cand.channel.id,
    entry.probe,
  );
  let prepared: Awaited<ReturnType<typeof prepareUpstreamRequest>>;
  try {
    pluginSignal.throwIfAborted();
    if (resources.interrupted(true)) throw resources.admissionError(resources.quotaLost(true));
    if (preparedAttempt) {
      prepared =
        "authorize" in preparedAttempt
          ? await preparedAttempt.authorize(attempt.signal())
          : preparedAttempt;
    } else {
      const canMutateClientBody = singleRoute && !isMultipartOp;
      const meteredValidation =
        candBilling.meteredAllowedServiceTier || candBilling.meteredAllowedHostedTools
          ? {
              ...(candBilling.meteredAllowedServiceTier
                ? { requiredServiceTier: candBilling.meteredAllowedServiceTier }
                : {}),
              ...(candBilling.meteredAllowedHostedTools
                ? { allowedHostedTools: candBilling.meteredAllowedHostedTools }
                : {}),
            }
          : undefined;
      const upstreamOpts = upstreamOptions(
        cand,
        attemptBody,
        canMutateClientBody,
        meteredValidation,
        options.outputBound,
      );
      prepared = await prepareUpstreamRequest({ ...upstreamOpts, signal: attempt.signal() });
    }
    const admission = deps.checkConsoleAdmission(request.billingAccount, request.key);
    if (admission) await admission;
  } catch (err) {
    if (err instanceof ModelError && /^(?:conversion_loss$|provider_)/.test(err.code)) {
      telemetry.recordAttemptFailure(err.code);
    }
    attempt.finishExchange();
    pluginSignal.throwIfAborted();
    if (hasBackup && isRouteCompatibilityError(err)) {
      channel.release();
      return { outcome: "FAILED", error: err };
    }
    if (
      err instanceof ModelError &&
      (err.code === "provider_capacity_unavailable" || err.code === "provider_plugin_fault")
    ) {
      channel.release();
      releaseBackups();
      await accounting.finishFailedRequest();
      throw err;
    }
    if (
      err instanceof ModelError &&
      (err.code === "provider_plugin_unavailable" || err.code === "provider_adapter_failed")
    ) {
      deps.metrics.recordUpstreamError(cand.channel.name, err.code);
      channel.fail("retryable", undefined, performance.now() - startedAt);
      return { outcome: "FAILED", error: err };
    }
    channel.release();
    releaseBackups();
    await accounting.finishFailedRequest();
    throw err;
  }

  telemetry.observePreparedOutput(prepared.outputLimit, options.outputBound);
  const provider = prepared.resolvedProvider;
  telemetry.observeAttempt({
    provider_name: provider.name,
    provider_version: provider.version,
    ...(provider.plugin_id && { provider_plugin_id: provider.plugin_id }),
  });

  return executeAttempt({
    request,
    resources,
    telemetry,
    accounting,
    attempt,
    candidate: cand,
    pricing: createAttemptPricing(operation, request.state, cand, candBilling),
    routing: {
      rejectedOutcome,
      releaseBackups,
      channel,
      holdChannel,
      recordDialFailure,
      preDispatchError: reservation.preDispatchGatewayError,
    },
    prepared,
    pluginSignal,
    preRequestAudit,
    chars,
    authorizedImages: measurement.images,
    settle: accounting.bindSettlement(
      activeAttemptId,
      cand,
      candBilling,
      chars,
      pluginSignal,
      isConversationalOperation(operation) ? startedAt : undefined,
    ),
    startedAt,
    attemptTimeoutMs,
    baseAttemptTimeoutMs,
    unaryClientAbortGraceMs: deps.config.unaryClientAbortGraceMs ?? 600_000,
    requireExecutionEvidence,
    supplierRequiresEvidence: requiresEvidence,
    retryBeforeStreamOutput:
      options.hasNextAttempt &&
      allowsFallback(
        {
          requireExecutionEvidence,
          operation,
          outcome: "UNKNOWN",
          videoAdmissionRetained: resources.videoAdmissionRetained,
          retryOnAmbiguous: cand.route.retry_policy.retry_on_ambiguous,
        },
        () => true,
      ),
    dispatch: reservation.dispatch,
    transport: gatewayModelTransport(deps),
    admitDispatch() {
      if (!deps.router.peekAvailable(cand.channel.id, entry.probe)) {
        throw new GatewayError(503, "no_route", "No healthy channel available for this model");
      }
      const unavailablePolicy = admitOutputPolicy(cand);
      if (unavailablePolicy) {
        attempt.dispose();
        return rejectOutputPolicy(unavailablePolicy);
      }
      if (!resources.interrupted(true)) return undefined;
      attempt.finishExchange();
      channel.release();
      releaseBackups();
      return accounting.finishFailedRequest().then(() => {
        throw resources.admissionError(resources.quotaLost(true));
      });
    },
    afterHeaders(status, headers) {
      if (status < 400 && request.stickyKey) {
        request.state.setStickyChannel(request.stickyKey, cand.channel.id);
      }
      const diagnostics = createResponseDiagnostics(
        deps,
        telemetry,
        prepared,
        cand.route.upstream_model,
        status,
        headers,
        providerIdHeader,
        operation,
      );
      const providerId = providerIdHeader
        ? providerReconciliationId(getHeaderValue(headers, providerIdHeader.toLowerCase()))
        : undefined;
      if (!providerId) return diagnostics;
      const persistenceStarted = telemetry.routingProcessingStart;
      return accounting.rememberProviderRequestId(activeAttemptId, providerId).then(() => {
        telemetry.excludeRoutingProcessing(persistenceStarted);
        return diagnostics;
      });
    },
  });
}
