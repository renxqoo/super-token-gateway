import type { Usage } from "@gateway/ai/values";
import { BillingError, type SettlementItem, type SettlementItemResult } from "@gateway/billing";
import type { CompiledSnapshot } from "@gateway/kernel";
import {
  buildPricingSnapshotSummary,
  evaluateSnapshotAtoms,
  evaluateSnapshotCost,
  evaluateSupplierCost,
  formatFxNumericSnapshot,
  resolveCustomerPricingSnapshot,
  resolveSupplierPricingSnapshot,
} from "../pricing.ts";
import { getPlanResolutionCache } from "../pricing-cache.ts";
import type { DispatchCandidate } from "../routing.ts";
import { resolveActiveFallbackSubsidy, type SubsidyReservationToken } from "../subsidy.ts";
import {
  candidateRouteKey,
  type FailureReleaseInput,
  type GatewayDeps,
  type RequestContext,
  type SettleSuccessInput,
} from "./types.ts";

export type RequestAccounting = {
  readonly isFinalized: boolean;
  getCustomerSnapshot(candidate: DispatchCandidate): CompiledSnapshot | null;
  setSubsidyReservation(token: SubsidyReservationToken | null): void;
  releaseSubsidyReservation(): void;
  estimateCustomerCostAtoms(candidate: DispatchCandidate, usage: Usage): bigint;
  settleSuccess(input: SettleSuccessInput): Promise<{
    result: SettlementItemResult;
    customerCostAtoms: bigint;
    supplierCostUsdAtoms: bigint;
    subsidyAtoms: bigint;
  }>;
  releaseOnFailure(input: FailureReleaseInput): Promise<void>;
};

function toBigIntCount(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) return 0n;
  return BigInt(raw);
}

function extractMediaUnits(usage: Usage): bigint {
  return (
    toBigIntCount(usage.images) +
    toBigIntCount(usage.audio_ms) +
    toBigIntCount(usage.video_ms) +
    toBigIntCount(usage.music_ms) +
    toBigIntCount(usage.pages)
  );
}

function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        onTimeout?.();
        reject(new BillingError("SETTLEMENT_TIMEOUT", "settlement_timeout", 503));
      }, timeoutMs);
      timer.unref();
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function createRequestAccounting(deps: GatewayDeps, ctx: RequestContext): RequestAccounting {
  const { apiKey, snapshot, primaryModel, admitted } = ctx;
  const {
    requestId,
    operation,
    serviceTier,
    pricingAttrs,
    requestMetrics,
    estimatedInputTokens,
    inputCharacters,
  } = ctx.decoded;
  let finalized = false;
  let activeSubsidyToken: SubsidyReservationToken | null = null;
  const executionMode = operation === "batches" ? "BATCH" : "SYNC";
  const planCache = getPlanResolutionCache(snapshot.pricingPlan);

  const resolveCandidateRegion = (candidate: DispatchCandidate): string | undefined => {
    const raw = candidate.route.channel.routingPolicy.region;
    return typeof raw === "string" && raw.length > 0 ? raw : undefined;
  };

  const getCustomerSnapshot = (candidate: DispatchCandidate): CompiledSnapshot | null => {
    if (planCache.targetedUpstreamAccountIds.size === 0) {
      const routeKey = candidateRouteKey(candidate.model.id, candidate.route.channelId);
      if (admitted.customerSnapshotsByRouteKey?.has(routeKey)) {
        return admitted.customerSnapshotsByRouteKey.get(routeKey) ?? null;
      }
      if (admitted.customerSnapshotsByModelId.has(candidate.model.id)) {
        return admitted.customerSnapshotsByModelId.get(candidate.model.id) ?? null;
      }
    }
    return resolveCustomerPricingSnapshot({
      plan: snapshot.pricingPlan,
      modelPublicId: candidate.model.publicId,
      operation,
      currency: apiKey.orgSettlementCurrency,
      ratedAtIso: admitted.admittedAtIso,
      ratedAtMs: admitted.admittedAtMs,
      organizationId: apiKey.organizationId,
      customerGroupId: apiKey.customerGroupId,
      channelId: candidate.route.channelId,
      executionMode,
      serviceTier,
      region: resolveCandidateRegion(candidate),
      upstreamAccountId: candidate.channelKey.id,
      attrs: pricingAttrs,
    });
  };

  const buildEvalExtras = (customMetrics?: Readonly<Record<string, string>>) => ({
    requestMetrics,
    customMetrics: customMetrics ?? admitted.requestCustomMetrics,
    attrs: pricingAttrs,
    estimatedInputTokens,
    outputBound: admitted.effectiveOutputBound,
  });

  const resolveCustomerCost = (candidate: DispatchCandidate, usage: Usage): bigint => {
    const customerSnap = getCustomerSnapshot(candidate);
    if (!customerSnap) return 0n;
    return evaluateSnapshotAtoms(customerSnap, usage, inputCharacters, buildEvalExtras());
  };

  return {
    get isFinalized() {
      return finalized;
    },

    getCustomerSnapshot,

    setSubsidyReservation(token: SubsidyReservationToken | null) {
      if (activeSubsidyToken) {
        deps.subsidyTracker.release(activeSubsidyToken);
      }
      activeSubsidyToken = token;
    },

    releaseSubsidyReservation() {
      if (activeSubsidyToken) {
        deps.subsidyTracker.release(activeSubsidyToken);
        activeSubsidyToken = null;
      }
    },

    estimateCustomerCostAtoms: resolveCustomerCost,

    async settleSuccess(input: SettleSuccessInput) {
      if (finalized) {
        return {
          result: {
            requestId,
            chargeId: null,
            organizationId: apiKey.organizationId,
            status: "ALREADY_SETTLED" as const,
            subDeductedAtoms: 0n,
            grantDeductedAtoms: 0n,
            cashDeductedAtoms: 0n,
          },
          customerCostAtoms: 0n,
          supplierCostUsdAtoms: 0n,
          subsidyAtoms: 0n,
        };
      }
      finalized = true;
      const reservedToken = activeSubsidyToken;
      activeSubsidyToken = null;
      let subsidySettled = false;
      let timedOut = false;
      let metricRecorded = false;
      try {
        const customerSnap = getCustomerSnapshot(input.candidate);
        const evalExtras = buildEvalExtras(input.customMetrics);
        let customerBreakdown = null;
        let actualCustomerCostAtoms = 0n;
        if (customerSnap) {
          if (customerSnap.card.cliff !== null) {
            customerBreakdown = evaluateSnapshotCost(
              customerSnap,
              input.usage,
              inputCharacters,
              evalExtras,
            );
            actualCustomerCostAtoms = customerBreakdown.total_atoms;
          } else {
            actualCustomerCostAtoms = evaluateSnapshotAtoms(
              customerSnap,
              input.usage,
              inputCharacters,
              evalExtras,
            );
          }
        }

        let subsidyAtoms = 0n;
        let customerCostAtoms = actualCustomerCostAtoms;
        if (
          input.primaryCandidate &&
          input.primaryCandidate.route.id !== input.candidate.route.id
        ) {
          const activeSubsidy = resolveActiveFallbackSubsidy(
            input.primaryCandidate.route,
            input.candidate.route,
            apiKey.organizationId,
          );
          if (activeSubsidy) {
            const primarySnap = getCustomerSnapshot(input.primaryCandidate);
            if (primarySnap) {
              const primaryCostAtoms = evaluateSnapshotAtoms(
                primarySnap,
                input.usage,
                inputCharacters,
                evalExtras,
              );
              const diff =
                actualCustomerCostAtoms > primaryCostAtoms
                  ? actualCustomerCostAtoms - primaryCostAtoms
                  : 0n;
              if (reservedToken) {
                subsidyAtoms = deps.subsidyTracker.settle(reservedToken, diff, deps.nowMs());
                subsidySettled = true;
                customerCostAtoms = actualCustomerCostAtoms - subsidyAtoms;
              } else if (diff > 0n) {
                subsidyAtoms = deps.subsidyTracker.tryConsume(
                  activeSubsidy.policy,
                  activeSubsidy.budgetKey,
                  diff,
                  deps.nowMs(),
                );
                customerCostAtoms = actualCustomerCostAtoms - subsidyAtoms;
              }
            } else if (reservedToken) {
              deps.subsidyTracker.release(reservedToken);
              subsidySettled = true;
            }
          } else if (reservedToken) {
            deps.subsidyTracker.release(reservedToken);
            subsidySettled = true;
          }
        } else if (reservedToken) {
          deps.subsidyTracker.release(reservedToken);
          subsidySettled = true;
        }

        const supplierSnap = resolveSupplierPricingSnapshot({
          plan: snapshot.pricingPlan,
          modelPublicId: input.candidate.model.publicId,
          operation,
          ratedAtIso: admitted.admittedAtIso,
          ratedAtMs: admitted.admittedAtMs,
          channelId: input.candidate.route.channelId,
          executionMode,
          serviceTier,
          region: resolveCandidateRegion(input.candidate),
          upstreamAccountId: input.candidate.channelKey.id,
          attrs: pricingAttrs,
        });
        const supplierEval = supplierSnap
          ? evaluateSupplierCost({
              plan: snapshot.pricingPlan,
              supplierSnapshot: supplierSnap,
              usage: input.usage,
              costMultiplierBps: input.candidate.route.channel.costMultiplierBps,
              ratedAtMs: admitted.admittedAtMs,
              currencyDecimals: snapshot.currencyDecimals,
              inputCharacters,
              evalExtras,
            })
          : { supplierCurrency: "USD", supplierCostAtoms: 0n, supplierCostUsdAtoms: 0n };

        const pricingSnapshot = buildPricingSnapshotSummary(
          customerSnap,
          supplierSnap,
          customerBreakdown,
        );
        const fxRateSnapshot = formatFxNumericSnapshot(customerSnap?.snapshot.fx_rate ?? null);

        const cacheWrite5m =
          input.usage.cache_write_5m_tokens !== undefined
            ? toBigIntCount(input.usage.cache_write_5m_tokens)
            : input.usage.cache_write_1h_tokens === undefined
              ? toBigIntCount(input.usage.cache_write_tokens)
              : 0n;
        const cacheWrite1h = toBigIntCount(input.usage.cache_write_1h_tokens);

        const item: SettlementItem = {
          ...(input.chargeId ? { id: input.chargeId } : {}),
          requestId,
          organizationId: apiKey.organizationId,
          apiKeyId: apiKey.id,
          memberUserId: apiKey.memberUserId,
          spendWindowKey: admitted.lease.spendWindowKey,
          modelId: input.candidate.model.id,
          channelId: input.candidate.route.channelId,
          channelKeyId: input.candidate.channelKey.id,
          operation,
          status: "SETTLED",
          inputTokens: toBigIntCount(input.usage.input_tokens),
          outputTokens: toBigIntCount(input.usage.output_tokens),
          cacheReadTokens: toBigIntCount(input.usage.cached_input_tokens),
          cacheWrite5mTokens: cacheWrite5m,
          cacheWrite1hTokens: cacheWrite1h,
          reasoningTokens: toBigIntCount(input.usage.reasoning_tokens),
          mediaUnits: extractMediaUnits(input.usage),
          customerCurrency: apiKey.orgSettlementCurrency,
          customerCostAtoms,
          supplierCurrency: supplierEval.supplierCurrency,
          supplierCostAtoms: supplierEval.supplierCostAtoms,
          supplierCostUsdAtoms: supplierEval.supplierCostUsdAtoms,
          subsidyAtoms,
          fxRateSnapshot,
          pricingSnapshot,
          responseId: input.responseId ?? null,
          latencyMs: Math.max(0, Math.trunc(input.latencyMs)),
          ttftMs:
            input.ttftMs !== undefined && input.ttftMs !== null
              ? Math.max(0, Math.trunc(input.ttftMs))
              : null,
          ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
        };

        const result = await runWithTimeout(
          deps.settlementBatcher.submit(item),
          deps.config.settlementTimeoutMs,
          () => {
            timedOut = true;
          },
        );
        metricRecorded = true;
        deps.metrics.recordSettlementBatch(result.status !== "ERROR");
        if (result.status === "ERROR") {
          throw new BillingError(
            result.errorCode ?? "SETTLEMENT_ERROR",
            result.error ?? "Settlement failed",
            503,
          );
        }
        return {
          result,
          customerCostAtoms,
          supplierCostUsdAtoms: supplierEval.supplierCostUsdAtoms,
          subsidyAtoms,
        };
      } catch (error) {
        if (!metricRecorded) deps.metrics.recordSettlementBatch(false);
        if (!timedOut) {
          await deps.quotaGuard
            .releaseHold(apiKey.organizationId, requestId)
            .catch(() => undefined);
        }
        if (error instanceof BillingError) throw error;
        throw new BillingError(
          timedOut ? "SETTLEMENT_TIMEOUT" : "SETTLEMENT_ERROR",
          error instanceof Error ? error.message : "Settlement failed",
          503,
          { cause: error },
        );
      } finally {
        if (reservedToken && !subsidySettled) {
          deps.subsidyTracker.release(reservedToken);
        }
        admitted.stopRenew();
      }
    },

    async releaseOnFailure(input: FailureReleaseInput) {
      if (finalized) return;
      finalized = true;
      if (activeSubsidyToken) {
        deps.subsidyTracker.release(activeSubsidyToken);
        activeSubsidyToken = null;
      }
      try {
        const shouldLogRow =
          input.recordErrorCharge === true || deps.config.requestLogMode === "all";
        if (shouldLogRow) {
          const customerSnap = input.candidate ? getCustomerSnapshot(input.candidate) : null;
          const item: SettlementItem = {
            requestId,
            organizationId: apiKey.organizationId,
            apiKeyId: apiKey.id,
            memberUserId: apiKey.memberUserId,
            spendWindowKey: admitted.lease.spendWindowKey,
            modelId: input.candidate?.model.id ?? primaryModel.id,
            channelId: input.candidate?.route.channelId ?? null,
            channelKeyId: input.candidate?.channelKey.id ?? null,
            operation,
            status: "ERROR",
            customerCurrency: apiKey.orgSettlementCurrency,
            customerCostAtoms: 0n,
            supplierCurrency: "USD",
            supplierCostAtoms: 0n,
            supplierCostUsdAtoms: 0n,
            subsidyAtoms: 0n,
            fxRateSnapshot: formatFxNumericSnapshot(customerSnap?.snapshot.fx_rate ?? null),
            pricingSnapshot: null,
            latencyMs: Math.max(0, Math.trunc(input.latencyMs)),
            errorCode: input.errorCode,
          };
          await runWithTimeout(
            deps.settlementBatcher.submit(item),
            deps.config.settlementTimeoutMs,
          ).catch(async () => {
            await deps.quotaGuard
              .releaseHold(apiKey.organizationId, requestId)
              .catch(() => undefined);
          });
        } else {
          await deps.quotaGuard
            .releaseHold(apiKey.organizationId, requestId)
            .catch(() => undefined);
        }
      } finally {
        admitted.stopRenew();
      }
    },
  };
}
