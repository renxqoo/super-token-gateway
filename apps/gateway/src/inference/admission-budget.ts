import {
  computeSpendWindowKey,
  hydrateKeySpend,
  hydrateMemberAllocation,
  hydrateOrgBalance,
  type RateLimitInfo,
  type ReserveRejectReason,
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
} from "../pricing.ts";
import { buildRateLimitResponseHeaders, GatewayAccessError } from "../rate-limit-headers.ts";
import type { DispatchCandidate } from "../routing.ts";
import type { CatalogModel, GatewaySnapshot } from "../snapshot.ts";
import { candidateRouteKey, type DecodedInferenceRequest, type GatewayDeps } from "./types.ts";

export function mapRejectReason(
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

export async function computeAvailableBudgetAtoms(input: {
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

export function resolveGlobalMinBalanceAtoms(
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

export function resolveEffectiveSnapshotForModel(input: {
  readonly modelId: string;
  readonly primaryCandidate: DispatchCandidate | undefined;
  readonly primaryRouteSnap: CompiledSnapshot | null;
  readonly distinctRouteCandidates: readonly DispatchCandidate[];
  readonly customerSnapshotsByRouteKey: ReadonlyMap<string, CompiledSnapshot | null>;
  readonly customerSnapshotsByModelId: ReadonlyMap<string, CompiledSnapshot | null>;
}): CompiledSnapshot | null {
  const {
    modelId,
    primaryCandidate,
    primaryRouteSnap,
    distinctRouteCandidates,
    customerSnapshotsByRouteKey,
    customerSnapshotsByModelId,
  } = input;
  if (primaryCandidate && primaryCandidate.model.id === modelId) {
    return primaryRouteSnap;
  }
  for (const cand of distinctRouteCandidates) {
    if (cand.model.id !== modelId) continue;
    const rKey = candidateRouteKey(cand.model.id, cand.route.channelId);
    if (customerSnapshotsByRouteKey.has(rKey)) {
      return customerSnapshotsByRouteKey.get(rKey) ?? null;
    }
  }
  return customerSnapshotsByModelId.get(modelId) ?? null;
}

export function isModelAffordableWithinBudget(input: {
  readonly modelId: string;
  readonly budgetAtoms: bigint;
  readonly outputBound: number;
  readonly decoded: DecodedInferenceRequest;
  readonly primaryCandidate: DispatchCandidate | undefined;
  readonly primaryRouteSnap: CompiledSnapshot | null;
  readonly distinctRouteCandidates: readonly DispatchCandidate[];
  readonly customerSnapshotsByRouteKey: ReadonlyMap<string, CompiledSnapshot | null>;
  readonly customerSnapshotsByModelId: ReadonlyMap<string, CompiledSnapshot | null>;
}): boolean {
  const {
    modelId,
    budgetAtoms,
    outputBound,
    decoded,
    primaryCandidate,
    primaryRouteSnap,
    distinctRouteCandidates,
    customerSnapshotsByRouteKey,
    customerSnapshotsByModelId,
  } = input;
  if (primaryCandidate && primaryCandidate.model.id === modelId) {
    if (!primaryRouteSnap) return true;
    if (
      quoteReservationAtoms(primaryRouteSnap, decoded.reservationMeasurement, outputBound) <=
      budgetAtoms
    ) {
      return true;
    }
  }
  let sawRoute = false;
  for (const cand of distinctRouteCandidates) {
    if (cand.model.id !== modelId) continue;
    sawRoute = true;
    const snap =
      customerSnapshotsByRouteKey.get(candidateRouteKey(cand.model.id, cand.route.channelId)) ??
      null;
    if (!snap) return true;
    if (quoteReservationAtoms(snap, decoded.reservationMeasurement, outputBound) <= budgetAtoms) {
      return true;
    }
  }
  if (sawRoute) return false;
  const fallbackSnap = customerSnapshotsByModelId.get(modelId) ?? null;
  if (!fallbackSnap) return true;
  return (
    quoteReservationAtoms(fallbackSnap, decoded.reservationMeasurement, outputBound) <= budgetAtoms
  );
}

export function computeRetryBudgetPlan(input: {
  readonly deps: GatewayDeps;
  readonly decoded: DecodedInferenceRequest;
  readonly availableBudgetAtoms: bigint;
  readonly canClampOutput: boolean;
  readonly effectiveOutputBound: number;
  readonly allPricedSnapshots: readonly CompiledSnapshot[];
  readonly distinctModels: readonly CatalogModel[];
  readonly distinctRouteCandidates: readonly DispatchCandidate[];
  readonly primaryCandidate: DispatchCandidate | undefined;
  readonly primaryRouteSnap: CompiledSnapshot | null;
  readonly customerSnapshotsByRouteKey: ReadonlyMap<string, CompiledSnapshot | null>;
  readonly customerSnapshotsByModelId: ReadonlyMap<string, CompiledSnapshot | null>;
}): {
  readonly retryEstAtoms: bigint | null;
  readonly retryOutputBound: number;
  readonly retryModels: readonly CatalogModel[];
} {
  const {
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
  } = input;

  let retryEstAtoms: bigint | null = null;
  let retryOutputBound = effectiveOutputBound;
  let retryModels: readonly CatalogModel[] = distinctModels;

  if (availableBudgetAtoms <= 0n) {
    return { retryEstAtoms, retryOutputBound, retryModels };
  }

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
    const probeOut = Math.min(effectiveOutputBound, minOut);
    const affordableModels = distinctModels.filter((m) =>
      isModelAffordableWithinBudget({
        modelId: m.id,
        budgetAtoms: availableBudgetAtoms,
        outputBound: probeOut,
        decoded,
        primaryCandidate,
        primaryRouteSnap,
        distinctRouteCandidates,
        customerSnapshotsByRouteKey,
        customerSnapshotsByModelId,
      }),
    );
    if (affordableModels.length > 0) {
      const affordableSnapshots = affordableModels
        .map((m) =>
          resolveEffectiveSnapshotForModel({
            modelId: m.id,
            primaryCandidate,
            primaryRouteSnap,
            distinctRouteCandidates,
            customerSnapshotsByRouteKey,
            customerSnapshotsByModelId,
          }),
        )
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

  return { retryEstAtoms, retryOutputBound, retryModels };
}
