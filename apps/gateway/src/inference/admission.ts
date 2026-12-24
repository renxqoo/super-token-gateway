import { extractCustomMetrics } from "@gateway/ai";
import { isConversationalOperation } from "@gateway/ai/values";
import {
  admitWithHydration,
  computeSpendWindowKey,
  hydrateKeySpend,
  hydrateMemberAllocation,
  hydrateOrgBalance,
  QuotaUnavailableError,
  type RateLimitInfo,
  type RenewHoldItem,
  type ReserveRejectReason,
  type ReserveRequest,
} from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import {
  convertAtomsWithFx,
  currencyDecimals as resolveCurrencyDecimals,
  findActiveFx,
  type CompiledSnapshot,
} from "@gateway/kernel";
import type { AuthenticatedApiKey } from "../auth.ts";
import {
  clampOutputForSnapshots,
  quoteMaxReservationAtoms,
  quoteReservationAtoms,
  resolveCustomerPricingSnapshot,
} from "../pricing.ts";
import { getPlanResolutionCache } from "../pricing-cache.ts";
import {
  buildRateLimitResponseHeaders,
  GatewayAccessError,
  resolveEffectiveRateLimits,
} from "../rate-limit-headers.ts";
import type { DispatchCandidate } from "../routing.ts";
import type { CatalogModel, GatewaySnapshot } from "../snapshot.ts";
import { resolveActiveFallbackSubsidy } from "../subsidy.ts";
import {
  candidateRouteKey,
  type AdmittedRequest,
  type DecodedInferenceRequest,
  type GatewayDeps,
} from "./types.ts";

type ActiveHoldEntry = {
  readonly orgId: string;
  readonly requestId: string;
  readonly ttlMs: number;
  readonly intervalMs: number;
  nextRenewAtMs: number;
};

type SharedHoldRenewer = {
  readonly entries: Map<string, ActiveHoldEntry>;
  timer: ReturnType<typeof setInterval> | null;
  tickMs: number;
};

const holdRenewers = new WeakMap<GatewayDeps["quotaGuard"], SharedHoldRenewer>();

export function registerSharedHoldRenewal(
  quotaGuard: GatewayDeps["quotaGuard"],
  orgId: string,
  requestId: string,
  ttlMs: number,
  intervalMs: number,
): () => void {
  let renewer = holdRenewers.get(quotaGuard);
  if (!renewer) {
    renewer = { entries: new Map(), timer: null, tickMs: 0 };
    holdRenewers.set(quotaGuard, renewer);
  }
  const safeInterval = Math.max(10, Math.trunc(intervalMs));
  const desiredTick = Math.min(1000, Math.max(10, Math.floor(safeInterval / 2)));
  const now = Date.now();
  const initialDelayMs = Math.max(10, Math.round(safeInterval * (0.9 + Math.random() * 0.2)));
  renewer.entries.set(requestId, {
    orgId,
    requestId,
    ttlMs,
    intervalMs: safeInterval,
    nextRenewAtMs: now + initialDelayMs,
  });
  if (!renewer.timer || desiredTick < renewer.tickMs) {
    if (renewer.timer) clearInterval(renewer.timer);
    renewer.tickMs = desiredTick;
    const currentRenewer = renewer;
    const timer = setInterval(() => {
      if (currentRenewer.entries.size === 0) {
        clearInterval(timer);
        if (currentRenewer.timer === timer) {
          currentRenewer.timer = null;
          currentRenewer.tickMs = 0;
        }
        return;
      }
      const tickNow = Date.now();
      const due: RenewHoldItem[] = [];
      for (const entry of currentRenewer.entries.values()) {
        if (tickNow >= entry.nextRenewAtMs) {
          entry.nextRenewAtMs = tickNow + entry.intervalMs;
          due.push({
            orgId: entry.orgId,
            requestId: entry.requestId,
            ttlMs: entry.ttlMs,
          });
        }
      }
      if (due.length > 0) {
        void quotaGuard.renewHoldBatch(due).catch(() => undefined);
      }
    }, desiredTick);
    timer.unref();
    renewer.timer = timer;
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    renewer.entries.delete(requestId);
    if (renewer.entries.size === 0 && renewer.timer) {
      clearInterval(renewer.timer);
      renewer.timer = null;
      renewer.tickMs = 0;
    }
  };
}

function mapRejectReason(
  reason: ReserveRejectReason,
  apiKey: AuthenticatedApiKey,
  deps: GatewayDeps,
  rateLimit: RateLimitInfo | undefined,
): GatewayError {
  switch (reason) {
    case "KEY_REVOKED":
      deps.apiKeyCache.invalidate(apiKey.keyHash);
      return new GatewayError(401, "invalid_api_key", "API key has been revoked");
    case "FROZEN_DEBT":
      return new GatewayError(
        402,
        "account_frozen_debt",
        "Organization wallet is frozen due to negative cash balance",
      );
    case "INSUFFICIENT_BALANCE":
      return new GatewayError(402, "insufficient_balance", "Insufficient organization balance");
    case "KEY_SPEND_LIMIT_EXCEEDED":
      return new GatewayError(402, "spend_limit_exceeded", "API key spend limit exceeded");
    case "MEMBER_ALLOCATION_EXCEEDED":
      return new GatewayError(
        402,
        "member_allocation_exceeded",
        "Member allocation exceeded or inactive",
      );
    case "ORG_CONCURRENCY_LIMIT":
    case "KEY_CONCURRENCY_LIMIT":
    case "ORG_MODEL_CONCURRENCY_LIMIT":
    case "KEY_MODEL_CONCURRENCY_LIMIT":
    case "RATE_LIMIT_RPM":
    case "RATE_LIMIT_TPM": {
      const scope =
        rateLimit?.scope ??
        (reason === "ORG_CONCURRENCY_LIMIT"
          ? "org"
          : reason === "ORG_MODEL_CONCURRENCY_LIMIT"
            ? "org_model"
            : reason === "KEY_MODEL_CONCURRENCY_LIMIT"
              ? "key_model"
              : "api_key");
      const kind =
        rateLimit?.limitKind ??
        (reason === "RATE_LIMIT_RPM" ? "rpm" : reason === "RATE_LIMIT_TPM" ? "tpm" : "concurrency");
      deps.metrics.recordRateLimitRejected(scope, kind);
      const retryAfterMs = rateLimit?.retryAfterMs ?? 1_000;
      const limitValue = rateLimit?.limitValue ?? 0;
      const message =
        reason === "ORG_CONCURRENCY_LIMIT"
          ? "Organization concurrency limit reached"
          : reason === "KEY_CONCURRENCY_LIMIT"
            ? "API key concurrency limit reached"
            : reason === "ORG_MODEL_CONCURRENCY_LIMIT"
              ? "Organization model concurrency limit reached"
              : reason === "KEY_MODEL_CONCURRENCY_LIMIT"
                ? "API key model concurrency limit reached"
                : reason === "RATE_LIMIT_RPM"
                  ? "Request rate limit (RPM) exceeded"
                  : "Token rate limit (TPM) exceeded";
      return new GatewayAccessError(429, "rate_limit_exceeded", message, {
        headers: buildRateLimitResponseHeaders(rateLimit, true),
        extra: {
          scope,
          limit_kind: kind,
          retry_after_ms: retryAfterMs,
          details: {
            limit_kind: kind,
            scope,
            limit: limitValue,
            retry_after_ms: retryAfterMs,
            ...(rateLimit?.singleRequestExceedsLimit
              ? { reason: "single_request_exceeds_tpm_limit" }
              : {}),
          },
        },
      });
    }
    case "DUPLICATE_REQUEST":
      return new GatewayError(409, "duplicate_request", "Duplicate in-flight request ID");
  }
}

async function computeAvailableBudgetAtoms(input: {
  deps: GatewayDeps;
  apiKey: AuthenticatedApiKey;
  minBalanceAtoms: bigint;
  nowMs: number;
}): Promise<bigint> {
  const { deps, apiKey, minBalanceAtoms, nowMs } = input;
  let orgState = await deps.quotaGuard.inspectOrgState(apiKey.organizationId);
  if (!orgState) {
    const snap = await hydrateOrgBalance(deps.db, apiKey.organizationId, nowMs);
    await deps.quotaGuard.hydrateOrg(snap);
    orgState = await deps.quotaGuard.inspectOrgState(apiKey.organizationId);
  }
  if (!orgState || orgState.frozenDebt) return 0n;
  const orgAvailable = orgState.availAtoms - orgState.reservedAtoms;
  if (orgAvailable <= 0n || orgAvailable < minBalanceAtoms) return 0n;

  let budget = orgAvailable;
  if (apiKey.spendLimitAtoms !== null && apiKey.spendLimitWindow) {
    const windowKey = computeSpendWindowKey(apiKey.spendLimitWindow, nowMs);
    let keyState = await deps.quotaGuard.inspectKeySpend(apiKey.id, windowKey);
    if (!keyState) {
      const snap = await hydrateKeySpend(deps.db, apiKey.id, windowKey);
      await deps.quotaGuard.hydrateKey(snap, apiKey.spendLimitWindow);
      keyState = await deps.quotaGuard.inspectKeySpend(apiKey.id, windowKey);
    }
    const keyHeadroom = keyState
      ? apiKey.spendLimitAtoms - keyState.spentAtoms - keyState.reservedAtoms
      : apiKey.spendLimitAtoms;
    if (keyHeadroom <= 0n) return 0n;
    if (keyHeadroom < budget) budget = keyHeadroom;
  }
  if (apiKey.memberUserId) {
    let memState = await deps.quotaGuard.inspectMemberAllocation(
      apiKey.organizationId,
      apiKey.memberUserId,
    );
    if (!memState) {
      const snap = await hydrateMemberAllocation(
        deps.db,
        apiKey.organizationId,
        apiKey.memberUserId,
      );
      await deps.quotaGuard.hydrateMemberAllocation(snap);
      memState = await deps.quotaGuard.inspectMemberAllocation(
        apiKey.organizationId,
        apiKey.memberUserId,
      );
    }
    if (
      !memState ||
      memState.revoked ||
      (memState.expiresAtMs > 0 && nowMs >= memState.expiresAtMs)
    ) {
      return 0n;
    }
    const memberHeadroom = memState.allocatedAtoms - memState.spentAtoms - memState.reservedAtoms;
    if (memberHeadroom <= 0n) return 0n;
    if (memberHeadroom < budget) budget = memberHeadroom;
  }
  return budget;
}

function resolveGlobalMinBalanceAtoms(
  snapshot: GatewaySnapshot,
  currency: string,
  ratedAtMs: number,
): bigint {
  if (currency === "POINTS") return snapshot.settings.globalMinBalancePointsAtoms;
  if (currency === "CNY" && snapshot.settings.globalMinBalanceCnyAtoms !== null) {
    return snapshot.settings.globalMinBalanceCnyAtoms;
  }
  const baseUsd = snapshot.settings.globalMinBalanceUsdAtoms;
  if (currency === "USD" || baseUsd <= 0n) return baseUsd;
  const fx = findActiveFx(snapshot.pricingPlan, "USD", currency, ratedAtMs);
  if (!fx) return 0n;
  return convertAtomsWithFx({
    atoms: baseUsd,
    rateNumerator: fx.rate.numerator,
    rateDenominator: fx.rate.denominator,
    baseDecimals: resolveCurrencyDecimals("USD", snapshot.currencyDecimals),
    quoteDecimals: resolveCurrencyDecimals(currency, snapshot.currencyDecimals),
    rounding: "ceil",
  });
}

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
  let admittedModels: CatalogModel[] = distinctModels;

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

      let retryEstAtoms: bigint | null = null;
      let retryOutputBound = effectiveOutputBound;
      let retryModels = distinctModels;

      if (availableBudgetAtoms > 0n) {
        if (canClampOutput) {
          const clampedAll = clampOutputForSnapshots({
            snapshots: allPricedSnapshots,
            measurement: decoded.reservationMeasurement,
            requestedOutputBound: effectiveOutputBound,
            availableBudgetAtoms,
            minClampedOutputTokens: deps.config.minClampedOutputTokens,
            requiredOutputTokens: decoded.requiredOutputTokens,
          });
          if (clampedAll.affordable) {
            retryEstAtoms = clampedAll.maxEstAtoms;
            retryOutputBound = clampedAll.outputBound;
          }
        }

        if (retryEstAtoms === null && distinctRouteCandidates.length > 1 && primaryRouteSnap) {
          const primaryCost = quoteReservationAtoms(
            primaryRouteSnap,
            decoded.reservationMeasurement,
            effectiveOutputBound,
          );
          if (primaryCost <= availableBudgetAtoms) {
            retryEstAtoms = primaryCost;
          }
        }

        if (retryEstAtoms === null && distinctModels.length > 1) {
          const minOut = canClampOutput
            ? Math.max(deps.config.minClampedOutputTokens, decoded.requiredOutputTokens)
            : effectiveOutputBound;
          const affordableModels = distinctModels.filter((m) => {
            const snap = customerSnapshotsByModelId.get(m.id);
            if (!snap) return true;
            return (
              quoteReservationAtoms(
                snap,
                decoded.reservationMeasurement,
                Math.min(effectiveOutputBound, minOut),
              ) <= availableBudgetAtoms
            );
          });
          if (affordableModels.length > 0) {
            const affordableSnapshots = affordableModels
              .map((m) => customerSnapshotsByModelId.get(m.id) ?? null)
              .filter((s): s is CompiledSnapshot => s !== null);
            if (affordableSnapshots.length === 0) {
              retryModels = affordableModels;
              retryEstAtoms = 0n;
            } else if (canClampOutput) {
              const clampedSubset = clampOutputForSnapshots({
                snapshots: affordableSnapshots,
                measurement: decoded.reservationMeasurement,
                requestedOutputBound: effectiveOutputBound,
                availableBudgetAtoms,
                minClampedOutputTokens: deps.config.minClampedOutputTokens,
                requiredOutputTokens: decoded.requiredOutputTokens,
              });
              if (clampedSubset.affordable) {
                retryModels = affordableModels;
                retryEstAtoms = clampedSubset.maxEstAtoms;
                retryOutputBound = clampedSubset.outputBound;
              }
            } else {
              const subsetCost = quoteMaxReservationAtoms(
                affordableSnapshots,
                decoded.reservationMeasurement,
                effectiveOutputBound,
              );
              if (subsetCost <= availableBudgetAtoms) {
                retryModels = affordableModels;
                retryEstAtoms = subsetCost;
              }
            }
          }
        }
      }

      if (retryEstAtoms !== null) {
        effectiveOutputBound = retryOutputBound;
        maxEstAtoms = retryEstAtoms;
        admittedModels = retryModels.filter((m) => {
          const snap = customerSnapshotsByModelId.get(m.id);
          if (!snap) return true;
          return (
            quoteReservationAtoms(snap, decoded.reservationMeasurement, effectiveOutputBound) <=
            maxEstAtoms
          );
        });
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
      const routeSnapForModel =
        primaryCandidate && primaryCandidate.model.id === m.id
          ? primaryRouteSnap
          : customerSnapshotsByModelId.get(m.id);
      if (
        !routeSnapForModel ||
        quoteReservationAtoms(
          routeSnapForModel,
          decoded.reservationMeasurement,
          effectiveOutputBound,
        ) <= maxEstAtoms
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
