import { isConversationalOperation } from "@gateway/ai/values";
import {
  admitWithHydration,
  computeSpendWindowKey,
  hydrateKeySpend,
  hydrateOrgBalance,
  QuotaUnavailableError,
  type ReserveRejectReason,
  type ReserveRequest,
} from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import type { AuthenticatedApiKey } from "../auth.ts";
import { clampOutputForBudget, estimateMaxCostAtoms, getCustomerRateBundle } from "../pricing.ts";
import type { CatalogModel, GatewaySnapshot } from "../snapshot.ts";
import type { AdmittedRequest, DecodedInferenceRequest, GatewayDeps } from "./types.ts";

function mapRejectReason(
  reason: ReserveRejectReason,
  apiKey: AuthenticatedApiKey,
  deps: GatewayDeps,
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
    case "ORG_CONCURRENCY_LIMIT":
      return new GatewayError(429, "rate_limit_exceeded", "Organization concurrency limit reached");
    case "KEY_CONCURRENCY_LIMIT":
      return new GatewayError(429, "rate_limit_exceeded", "API key concurrency limit reached");
    case "RATE_LIMIT_RPM":
      return new GatewayError(429, "rate_limit_exceeded", "API key RPM limit exceeded");
    case "RATE_LIMIT_TPM":
      return new GatewayError(429, "rate_limit_exceeded", "API key TPM limit exceeded");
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
  return budget;
}

export async function admitInferenceRequest(input: {
  deps: GatewayDeps;
  apiKey: AuthenticatedApiKey;
  snapshot: GatewaySnapshot;
  model: CatalogModel;
  decoded: DecodedInferenceRequest;
}): Promise<AdmittedRequest> {
  const { deps, apiKey, snapshot, model, decoded } = input;
  const pricing = snapshot.pricingByModelId.get(model.id);
  const customerBundle = pricing
    ? getCustomerRateBundle(pricing, apiKey.orgSettlementCurrency, snapshot.settings.pointsPerUsd)
    : null;
  const globalMin =
    apiKey.orgSettlementCurrency === "POINTS"
      ? snapshot.settings.globalMinBalancePointsAtoms
      : snapshot.settings.globalMinBalanceUsdAtoms;
  const minBalanceAtoms =
    apiKey.orgMinBalanceAtoms > globalMin ? apiKey.orgMinBalanceAtoms : globalMin;

  let effectiveOutputBound = decoded.requestedOutputBound;
  let maxEstAtoms = customerBundle
    ? estimateMaxCostAtoms(customerBundle, decoded.estimatedInputTokens, effectiveOutputBound)
    : 0n;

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
  });

  const canClampOutput =
    customerBundle !== null &&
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
      canClampOutput &&
      (result.reason === "INSUFFICIENT_BALANCE" || result.reason === "KEY_SPEND_LIMIT_EXCEEDED")
    ) {
      const availableBudgetAtoms = await computeAvailableBudgetAtoms({
        deps,
        apiKey,
        minBalanceAtoms,
        nowMs: result.nowMs,
      });
      const clamped = clampOutputForBudget({
        bundle: customerBundle,
        estimatedInputTokens: decoded.estimatedInputTokens,
        requestedOutputBound: effectiveOutputBound,
        availableBudgetAtoms,
        minClampedOutputTokens: deps.config.minClampedOutputTokens,
        requiredOutputTokens: decoded.requiredOutputTokens,
      });
      if (clamped.clamped && clamped.affordable) {
        effectiveOutputBound = clamped.outputBound;
        maxEstAtoms = clamped.maxEstAtoms;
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
    throw mapRejectReason(result.reason, apiKey, deps);
  }
  if (result.status !== "OK") {
    throw new GatewayError(503, "quota_unavailable", "Quota admission could not be completed");
  }

  let renewStopped = false;
  const renewTimer = setInterval(() => {
    if (renewStopped) return;
    void deps.quotaGuard
      .renewHold(apiKey.organizationId, decoded.requestId, deps.config.holdTtlMs)
      .catch(() => undefined);
  }, deps.config.holdRenewIntervalMs);
  renewTimer.unref();

  const stopRenew = () => {
    if (renewStopped) return;
    renewStopped = true;
    clearInterval(renewTimer);
  };

  return {
    lease: result.lease,
    effectiveOutputBound,
    maxEstAtoms,
    customerBundle,
    stopRenew,
  };
}
