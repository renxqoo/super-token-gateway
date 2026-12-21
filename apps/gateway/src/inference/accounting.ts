import type { Usage } from "@gateway/ai/values";
import { BillingError, type SettlementItem, type SettlementItemResult } from "@gateway/billing";
import {
  computeBundleCostAtoms,
  getCustomerRateBundle,
  getSupplierRateBundle,
} from "../pricing.ts";
import type { DispatchCandidate } from "../routing.ts";
import type {
  FailureReleaseInput,
  GatewayDeps,
  RequestContext,
  SettleSuccessInput,
} from "./types.ts";

export type RequestAccounting = {
  readonly isFinalized: boolean;
  estimateCustomerCostAtoms(candidate: DispatchCandidate, usage: Usage): bigint;
  settleSuccess(input: SettleSuccessInput): Promise<{
    result: SettlementItemResult;
    customerCostAtoms: bigint;
    supplierCostUsdAtoms: bigint;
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
  const { apiKey, snapshot, decoded, primaryModel, admitted } = ctx;
  let finalized = false;

  const resolveCustomerCost = (candidate: DispatchCandidate, usage: Usage): bigint => {
    const pricing = candidate.pricing ?? snapshot.pricingByModelId.get(candidate.model.id);
    const customerBundle = pricing
      ? getCustomerRateBundle(pricing, apiKey.orgSettlementCurrency, snapshot.settings.pointsPerUsd)
      : admitted.customerBundle;
    return customerBundle ? computeBundleCostAtoms(usage, customerBundle) : 0n;
  };

  return {
    get isFinalized() {
      return finalized;
    },

    estimateCustomerCostAtoms: resolveCustomerCost,

    async settleSuccess(input: SettleSuccessInput) {
      if (finalized) {
        return {
          result: {
            requestId: decoded.requestId,
            chargeId: null,
            organizationId: apiKey.organizationId,
            status: "ALREADY_SETTLED" as const,
            subDeductedAtoms: 0n,
            grantDeductedAtoms: 0n,
            cashDeductedAtoms: 0n,
          },
          customerCostAtoms: 0n,
          supplierCostUsdAtoms: 0n,
        };
      }
      finalized = true;
      let timedOut = false;
      let metricRecorded = false;
      try {
        const pricing =
          input.candidate.pricing ?? snapshot.pricingByModelId.get(input.candidate.model.id);
        const supplierBundle = pricing
          ? getSupplierRateBundle(pricing, input.candidate.route.channel.costMultiplierBps)
          : null;

        const customerCostAtoms = resolveCustomerCost(input.candidate, input.usage);
        const supplierCostUsdAtoms = supplierBundle
          ? computeBundleCostAtoms(input.usage, supplierBundle)
          : 0n;

        const cacheWrite5m =
          input.usage.cache_write_5m_tokens !== undefined
            ? toBigIntCount(input.usage.cache_write_5m_tokens)
            : input.usage.cache_write_1h_tokens === undefined
              ? toBigIntCount(input.usage.cache_write_tokens)
              : 0n;
        const cacheWrite1h = toBigIntCount(input.usage.cache_write_1h_tokens);

        const item: SettlementItem = {
          requestId: decoded.requestId,
          organizationId: apiKey.organizationId,
          apiKeyId: apiKey.id,
          spendWindowKey: admitted.lease.spendWindowKey,
          modelId: input.candidate.model.id,
          channelId: input.candidate.route.channelId,
          channelKeyId: input.candidate.channelKey.id,
          operation: decoded.operation,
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
          supplierCostUsdAtoms,
          fxRateSnapshot:
            apiKey.orgSettlementCurrency === "POINTS"
              ? snapshot.settings.pointsPerUsd.toString()
              : "1",
          latencyMs: Math.max(0, Math.trunc(input.latencyMs)),
          ttftMs:
            input.ttftMs !== undefined && input.ttftMs !== null
              ? Math.max(0, Math.trunc(input.ttftMs))
              : null,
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
        return { result, customerCostAtoms, supplierCostUsdAtoms };
      } catch (error) {
        if (!metricRecorded) deps.metrics.recordSettlementBatch(false);
        if (!timedOut) {
          await deps.quotaGuard
            .releaseHold(apiKey.organizationId, decoded.requestId)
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
        admitted.stopRenew();
      }
    },

    async releaseOnFailure(input: FailureReleaseInput) {
      if (finalized) return;
      finalized = true;
      try {
        const shouldLogRow =
          input.recordErrorCharge === true || deps.config.requestLogMode === "all";
        if (shouldLogRow) {
          const item: SettlementItem = {
            requestId: decoded.requestId,
            organizationId: apiKey.organizationId,
            apiKeyId: apiKey.id,
            spendWindowKey: admitted.lease.spendWindowKey,
            modelId: input.candidate?.model.id ?? primaryModel.id,
            channelId: input.candidate?.route.channelId ?? null,
            channelKeyId: input.candidate?.channelKey.id ?? null,
            operation: decoded.operation,
            status: "ERROR",
            customerCurrency: apiKey.orgSettlementCurrency,
            customerCostAtoms: 0n,
            supplierCostUsdAtoms: 0n,
            fxRateSnapshot:
              apiKey.orgSettlementCurrency === "POINTS"
                ? snapshot.settings.pointsPerUsd.toString()
                : "1",
            latencyMs: Math.max(0, Math.trunc(input.latencyMs)),
            errorCode: input.errorCode,
          };
          await runWithTimeout(
            deps.settlementBatcher.submit(item),
            deps.config.settlementTimeoutMs,
          ).catch(async () => {
            await deps.quotaGuard
              .releaseHold(apiKey.organizationId, decoded.requestId)
              .catch(() => undefined);
          });
        } else {
          await deps.quotaGuard
            .releaseHold(apiKey.organizationId, decoded.requestId)
            .catch(() => undefined);
        }
      } finally {
        admitted.stopRenew();
      }
    },
  };
}
