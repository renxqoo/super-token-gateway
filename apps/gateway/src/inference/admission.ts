import { extractCustomMetrics } from "@gateway/ai";
import { isConversationalOperation } from "@gateway/ai/values";
import { admitWithHydration, QuotaUnavailableError, type ReserveRequest } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import type { CompiledSnapshot } from "@gateway/kernel";
import type { AuthenticatedApiKey } from "../auth.ts";
import {
  quoteMaxReservationAtoms,
  quoteReservationAtoms,
  resolveCustomerPricingSnapshot,
} from "../pricing.ts";
import { getPlanResolutionCache } from "../pricing-cache.ts";
import { resolveEffectiveRateLimits } from "../rate-limit-headers.ts";
import type { DispatchCandidate } from "../routing.ts";
import type { CatalogModel, GatewaySnapshot } from "../snapshot.ts";
import { resolveActiveFallbackSubsidy } from "../subsidy.ts";
import {
  computeAvailableBudgetAtoms,
  computeRetryBudgetPlan,
  isModelAffordableWithinBudget,
  mapRejectReason,
  resolveGlobalMinBalanceAtoms,
} from "./admission-budget.ts";
import { registerSharedHoldRenewal } from "./hold-renewer.ts";
import {
  candidateRouteKey,
  type AdmittedRequest,
  type DecodedInferenceRequest,
  type GatewayDeps,
} from "./types.ts";

export { registerSharedHoldRenewal } from "./hold-renewer.ts";

function resolveChannelRegion(routingPolicy: { region?: unknown }): string | undefined {
  return typeof routingPolicy.region === "string" && routingPolicy.region.length > 0
    ? routingPolicy.region
    : undefined;
}

export async function admitInferenceRequest(input: {
  deps: GatewayDeps;
  apiKey: AuthenticatedApiKey;
  snapshot: GatewaySnapshot;
  model: CatalogModel;
  candidateModels?: readonly CatalogModel[] | undefined;
  candidates?: readonly DispatchCandidate[] | undefined;
  primaryCandidate?: DispatchCandidate | undefined;
  decoded: DecodedInferenceRequest;
}): Promise<AdmittedRequest> {
  const { deps, apiKey, snapshot, model, decoded } = input;
  const admittedAtMs = deps.nowMs();
  const planCache = getPlanResolutionCache(snapshot.pricingPlan);
  const admittedAtIso =
    !planCache.hasTimeWindows && planCache.exactTransitionsMs.length === 0
      ? ""
      : new Date(admittedAtMs).toISOString();

  const distinctModels: CatalogModel[] = [];
  const seenModelIds = new Set<string>();
  for (const m of input.candidateModels && input.candidateModels.length > 0
    ? input.candidateModels
    : [model]) {
    if (seenModelIds.has(m.id)) continue;
    seenModelIds.add(m.id);
    distinctModels.push(m);
  }

  const executionMode = decoded.operation === "batches" ? "BATCH" : "SYNC";
  const customerSnapshotsByModelId = new Map<string, CompiledSnapshot | null>();
  for (const m of distinctModels) {
    customerSnapshotsByModelId.set(
      m.id,
      resolveCustomerPricingSnapshot({
        plan: snapshot.pricingPlan,
        modelPublicId: m.publicId,
        operation: decoded.operation,
        currency: apiKey.orgSettlementCurrency,
        ratedAtIso: admittedAtIso,
        ratedAtMs: admittedAtMs,
        organizationId: apiKey.organizationId,
        customerGroupId: apiKey.customerGroupId,
        executionMode,
        serviceTier: decoded.serviceTier,
        attrs: decoded.pricingAttrs,
      }),
    );
  }

  const customerSnapshotsByRouteKey = new Map<string, CompiledSnapshot | null>();
  const distinctRouteCandidates: DispatchCandidate[] = [];
  const extraTargetedKeySnapshots: CompiledSnapshot[] = [];
  const planHasRouteSpecificTargets =
    planCache.targetedChannelIds.size > 0 ||
    planCache.hasRegionModifiers ||
    planCache.targetedUpstreamAccountIds.size > 0;
  const resolveCandidateSnapshot = (cand: DispatchCandidate): CompiledSnapshot | null =>
    resolveCustomerPricingSnapshot({
      plan: snapshot.pricingPlan,
      modelPublicId: cand.model.publicId,
      operation: decoded.operation,
      currency: apiKey.orgSettlementCurrency,
      ratedAtIso: admittedAtIso,
      ratedAtMs: admittedAtMs,
      organizationId: apiKey.organizationId,
      customerGroupId: apiKey.customerGroupId,
      channelId: cand.route.channelId,
      executionMode,
      serviceTier: decoded.serviceTier,
      region: resolveChannelRegion(cand.route.channel.routingPolicy),
      upstreamAccountId: cand.channelKey.id,
      attrs: decoded.pricingAttrs,
    });
  const registerRouteSnapshot = (cand: DispatchCandidate) => {
    const rKey = candidateRouteKey(cand.model.id, cand.route.channelId);
    if (customerSnapshotsByRouteKey.has(rKey)) return;
    if (!planHasRouteSpecificTargets && customerSnapshotsByModelId.has(cand.model.id)) {
      customerSnapshotsByRouteKey.set(rKey, customerSnapshotsByModelId.get(cand.model.id) ?? null);
      return;
    }
    customerSnapshotsByRouteKey.set(rKey, resolveCandidateSnapshot(cand));
  };
  if (input.primaryCandidate) {
    registerRouteSnapshot(input.primaryCandidate);
  }
  if (input.candidates && input.candidates.length > 0) {
    const seenRouteKeys = new Set<string>();
    const seenKeySnaps = new Set<string>();
    for (const cand of input.candidates) {
      const rKey = candidateRouteKey(cand.model.id, cand.route.channelId);
      if (!seenRouteKeys.has(rKey)) {
        seenRouteKeys.add(rKey);
        distinctRouteCandidates.push(cand);
        registerRouteSnapshot(cand);
        seenKeySnaps.add(`${rKey}:${cand.channelKey.id}`);
      } else if (
        planCache.targetedUpstreamAccountIds.size > 0 &&
        planCache.targetedUpstreamAccountIds.has(cand.channelKey.id.toLowerCase()) &&
        !seenKeySnaps.has(`${rKey}:${cand.channelKey.id}`)
      ) {
        seenKeySnaps.add(`${rKey}:${cand.channelKey.id}`);
        const extraSnap = resolveCandidateSnapshot(cand);
        if (extraSnap) extraTargetedKeySnapshots.push(extraSnap);
      }
    }
  }

  const primaryCandidate = input.primaryCandidate ?? distinctRouteCandidates[0];
  const primaryRouteSnap = primaryCandidate
    ? (customerSnapshotsByRouteKey.get(
        candidateRouteKey(primaryCandidate.model.id, primaryCandidate.route.channelId),
      ) ?? null)
    : (customerSnapshotsByModelId.get(model.id) ?? null);

  const effectiveCandidateSnapshots: CompiledSnapshot[] = [];
  if (distinctRouteCandidates.length === 1) {
    const only = distinctRouteCandidates[0]!;
    const onlySnap =
      customerSnapshotsByRouteKey.get(candidateRouteKey(only.model.id, only.route.channelId)) ??
      null;
    if (onlySnap) effectiveCandidateSnapshots.push(onlySnap);
  } else if (distinctRouteCandidates.length > 1) {
    const primaryEstAtRequested = primaryRouteSnap
      ? quoteReservationAtoms(
          primaryRouteSnap,
          decoded.reservationMeasurement,
          decoded.requestedOutputBound,
        )
      : 0n;
    for (let idx = 0; idx < distinctRouteCandidates.length; idx++) {
      const cand = distinctRouteCandidates[idx]!;
      const snap =
        customerSnapshotsByRouteKey.get(candidateRouteKey(cand.model.id, cand.route.channelId)) ??
        null;
      if (!snap) continue;
      if (primaryCandidate && primaryRouteSnap && cand.route.id !== primaryCandidate.route.id) {
        const sub = resolveActiveFallbackSubsidy(
          primaryCandidate.route,
          cand.route,
          apiKey.organizationId,
        );
        if (sub) {
          const candEst = quoteReservationAtoms(
            snap,
            decoded.reservationMeasurement,
            decoded.requestedOutputBound,
          );
          const diff = candEst > primaryEstAtRequested ? candEst - primaryEstAtRequested : 0n;
          if (
            diff > 0n &&
            deps.subsidyTracker.canAbsorb(sub.policy, sub.budgetKey, diff, admittedAtMs)
          ) {
            effectiveCandidateSnapshots.push(primaryRouteSnap);
            continue;
          }
        }
      }
      effectiveCandidateSnapshots.push(snap);
    }
  } else {
    for (const m of distinctModels) {
      const snap = customerSnapshotsByModelId.get(m.id) ?? null;
      if (snap) effectiveCandidateSnapshots.push(snap);
    }
  }
  for (const extraSnap of extraTargetedKeySnapshots) {
    effectiveCandidateSnapshots.push(extraSnap);
  }
  const allPricedSnapshots = effectiveCandidateSnapshots;
  const requestCustomMetrics: Record<string, string> = {};
  for (const snap of allPricedSnapshots) {
    const exts = snap.card.formula?.customExtractors;
    if (!exts || exts.length === 0) continue;
    Object.assign(requestCustomMetrics, extractCustomMetrics(decoded.clientBody, exts, "request"));
  }
  const hasRequestCustomMetrics = Object.keys(requestCustomMetrics).length > 0;
  if (hasRequestCustomMetrics) {
    decoded.reservationMeasurement.customMetrics = requestCustomMetrics;
  }

  const globalMin = resolveGlobalMinBalanceAtoms(
    snapshot,
    apiKey.orgSettlementCurrency,
    admittedAtMs,
  );
  const minBalanceAtoms =
    apiKey.orgMinBalanceAtoms > globalMin ? apiKey.orgMinBalanceAtoms : globalMin;

  let effectiveOutputBound = decoded.requestedOutputBound;
  let maxEstAtoms = quoteMaxReservationAtoms(
    allPricedSnapshots,
    decoded.reservationMeasurement,
    effectiveOutputBound,
  );
  let admittedModels: readonly CatalogModel[] = distinctModels;

  const effectiveLimits = resolveEffectiveRateLimits(apiKey, model, snapshot);

  const buildReserveReq = (estAtoms: bigint, outBound: number): ReserveRequest => ({
    organizationId: apiKey.organizationId,
    requestId: decoded.requestId,
    apiKeyId: apiKey.id,
    keyHash: apiKey.keyHash,
    gwId: deps.config.instanceId,
    maxEstAtoms: estAtoms,
    minBalanceAtoms,
    ttlMs: deps.config.holdTtlMs,
    orgMaxConcurrency: apiKey.orgMaxConcurrency,
    keyMaxConcurrency: apiKey.maxConcurrency,
    rpmLimit: apiKey.rpmLimit,
    tpmLimit: apiKey.tpmLimit,
    estTokens: BigInt(decoded.estimatedInputTokens + outBound),
    spendLimitAtoms: apiKey.spendLimitAtoms,
    spendLimitWindow: apiKey.spendLimitWindow,
    memberUserId: apiKey.memberUserId,
    modelId: model.id,
    orgRpmLimit: effectiveLimits.orgRpmLimit > 0 ? effectiveLimits.orgRpmLimit : null,
    orgTpmLimit: effectiveLimits.orgTpmLimit > 0n ? effectiveLimits.orgTpmLimit : null,
    orgModelMaxConcurrency:
      effectiveLimits.orgModelMaxConcurrency > 0 ? effectiveLimits.orgModelMaxConcurrency : null,
    orgModelRpmLimit:
      effectiveLimits.orgModelRpmLimit > 0 ? effectiveLimits.orgModelRpmLimit : null,
    orgModelTpmLimit:
      effectiveLimits.orgModelTpmLimit > 0n ? effectiveLimits.orgModelTpmLimit : null,
    keyModelMaxConcurrency:
      effectiveLimits.keyModelMaxConcurrency > 0 ? effectiveLimits.keyModelMaxConcurrency : null,
    keyModelRpmLimit:
      effectiveLimits.keyModelRpmLimit > 0 ? effectiveLimits.keyModelRpmLimit : null,
    keyModelTpmLimit:
      effectiveLimits.keyModelTpmLimit > 0n ? effectiveLimits.keyModelTpmLimit : null,
  });

  const canClampOutput =
    allPricedSnapshots.length > 0 &&
    effectiveOutputBound > 0 &&
    (isConversationalOperation(decoded.operation) || decoded.operation === "completions");

  let result;
  try {
    result = await admitWithHydration(
      deps.db,
      deps.quotaGuard,
      buildReserveReq(maxEstAtoms, effectiveOutputBound),
    );
    if (result.configEpoch > snapshot.configEpoch) {
      deps.snapshotStore.notifyEpoch(result.configEpoch);
    }

    if (
      result.status === "REJECT" &&
      (result.reason === "INSUFFICIENT_BALANCE" ||
        result.reason === "KEY_SPEND_LIMIT_EXCEEDED" ||
        result.reason === "MEMBER_ALLOCATION_EXCEEDED") &&
      (canClampOutput || distinctModels.length > 1 || distinctRouteCandidates.length > 1)
    ) {
      const availableBudgetAtoms = await computeAvailableBudgetAtoms({
        deps,
        apiKey,
        minBalanceAtoms,
        nowMs: result.nowMs,
      });
      const plan = computeRetryBudgetPlan({
        deps,
        decoded,
        availableBudgetAtoms,
        canClampOutput,
        effectiveOutputBound,
        allPricedSnapshots,
        distinctModels,
        distinctRouteCandidates,
        primaryCandidate,
        primaryRouteSnap,
        customerSnapshotsByRouteKey,
        customerSnapshotsByModelId,
      });

      if (plan.retryEstAtoms !== null) {
        effectiveOutputBound = plan.retryOutputBound;
        maxEstAtoms = plan.retryEstAtoms;
        admittedModels = plan.retryModels.filter((m) =>
          isModelAffordableWithinBudget({
            modelId: m.id,
            budgetAtoms: maxEstAtoms,
            outputBound: effectiveOutputBound,
            decoded,
            primaryCandidate,
            primaryRouteSnap,
            distinctRouteCandidates,
            customerSnapshotsByRouteKey,
            customerSnapshotsByModelId,
          }),
        );
        result = await admitWithHydration(
          deps.db,
          deps.quotaGuard,
          buildReserveReq(maxEstAtoms, effectiveOutputBound),
        );
        if (result.configEpoch > snapshot.configEpoch) {
          deps.snapshotStore.notifyEpoch(result.configEpoch);
        }
      }
    }
  } catch (error) {
    if (error instanceof QuotaUnavailableError) {
      throw new GatewayError(503, "quota_unavailable", "Quota service is temporarily unavailable");
    }
    throw error;
  }

  if (result.status === "REJECT") {
    throw mapRejectReason(result.reason, apiKey, deps, result.rateLimit);
  }
  if (result.status !== "OK") {
    throw new GatewayError(503, "quota_unavailable", "Quota admission could not be completed");
  }

  const admittedModelIds = new Set<string>();
  if (admittedModels.length === 1 && distinctModels.length === 1) {
    admittedModelIds.add(admittedModels[0]!.id);
  } else {
    for (const m of admittedModels) {
      if (
        isModelAffordableWithinBudget({
          modelId: m.id,
          budgetAtoms: maxEstAtoms,
          outputBound: effectiveOutputBound,
          decoded,
          primaryCandidate,
          primaryRouteSnap,
          distinctRouteCandidates,
          customerSnapshotsByRouteKey,
          customerSnapshotsByModelId,
        })
      ) {
        admittedModelIds.add(m.id);
      }
    }
  }

  const stopRenew = registerSharedHoldRenewal(
    deps.quotaGuard,
    apiKey.organizationId,
    decoded.requestId,
    deps.config.holdTtlMs,
    deps.config.holdRenewIntervalMs,
  );

  return {
    lease: result.lease,
    admittedAtMs,
    admittedAtIso,
    effectiveOutputBound,
    maxEstAtoms,
    minBalanceAtoms,
    customerSnapshotsByModelId,
    customerSnapshotsByRouteKey,
    ...(hasRequestCustomMetrics ? { requestCustomMetrics } : {}),
    admittedModelIds,
    ...(result.rateLimit ? { rateLimit: result.rateLimit } : {}),
    stopRenew,
  };
}
