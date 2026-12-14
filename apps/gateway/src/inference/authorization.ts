import { AMOUNT_DECIMALS, SERVICE_POINTS, type Rational } from "@gateway/kernel";
import { GatewayError } from "@gateway/contracts";
import type { Dimension } from "@gateway/ai/values";
import type { ProviderRoutingPreferences } from "./routing-extensions.ts";
import { hostedToolCallLimit, type PreparedUpstreamRequest } from "@gateway/ai";
import { isConversationalOperation, type Operation } from "@gateway/ai/values";
type UsageCachePartition = PreparedUpstreamRequest["mergedOverrides"]["usage_cache_partition"];
import { routeBinding } from "./provider-binding.ts";
import { supplierReconciliation } from "./failover-policy.ts";
import type { InferenceRequest } from "./types.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import { hasPricedDimensionInPriceVersion } from "../pricing.ts";
import type { ReservationOutputBound, ReservationMeasurement } from "@gateway/kernel";
import type { PriceVersionRecord, SettlementAuthorization } from "@gateway/ledger";
import type { EffectiveCustomerPrice } from "../pricing.ts";

export function requiresCacheEvidence(
  operation: Operation,
  partition: UsageCachePartition | undefined,
  customer: EffectiveCustomerPrice,
  supplier: PriceVersionRecord,
) {
  if (!isConversationalOperation(operation) || !partition?.miss_field || partition.writes)
    return false;
  return (
    [customer.price, supplier].some(
      (price) =>
        price.basis === "PROVIDER_USAGE" &&
        (price.rates.cached_input_tokens !== undefined ||
          hasPricedDimensionInPriceVersion(price, "cached_input_tokens")),
    ) ||
    [
      customer.customerSnapshot,
      customer.supplierSnapshot,
      ...(customer.supplierTierSnapshots?.values() ?? []),
    ].some(
      (snapshot) =>
        snapshot?.basis === "PROVIDER_USAGE" &&
        snapshot.effective_card.rates.cached_input_tokens !== undefined,
    )
  );
}

export function reservationAuthorization(
  customer: EffectiveCustomerPrice,
  candidate: HydratedCandidate,
  request: InferenceRequest,
  bound: ReservationOutputBound | undefined,
) {
  const { operation, snap } = request;
  const supplier = candidate.costPrice;
  const partition = routeBinding(snap, candidate.channel, candidate.route)?.overrides
    .usage_cache_partition;
  const outputLimit =
    typeof bound === "number" &&
    (isConversationalOperation(operation) || operation === "completions")
      ? String(bound)
      : undefined;
  const usageAuthorization = authorizationForPrice(customer, supplier, outputLimit);
  if (requiresCacheEvidence(operation, partition, customer, supplier))
    usageAuthorization.cache_evidence = "required";
  if (
    usageAuthorization.cache_evidence === "required" &&
    operation === "chat" &&
    request.billingAccount.currency !== SERVICE_POINTS &&
    !request.key.enterprise_member_id
  ) {
    const { requiresEvidence, providerIdHeader, providerIdPath } =
      supplierReconciliation(candidate);
    usageAuthorization.conversation_v1 = {
      transport: request.isStream ? "sse" : "json",
      adapter_version_id: candidate.channel.adapter_version_id,
      upstream_model: candidate.route.upstream_model,
      ...(!candidate.channel.adapter_config.reconciliation_evidence_required &&
        !requiresEvidence &&
        !providerIdHeader &&
        !providerIdPath && { waiver_without_lookup: true }),
    };
  }
  return {
    usageAuthorization,
    pricingTerms: {
      customer: customer.price,
      supplier,
      supplier_tiers: customer.supplierTierSnapshots,
    },
  };
}

export function supplierSettlementSnapshot(
  price: EffectiveCustomerPrice,
  tier: string | undefined,
) {
  return (
    (tier
      ? (price.supplierTierSnapshots?.get(tier) ?? price.supplierTierSnapshots?.get(undefined))
      : undefined) ?? price.supplierSnapshot
  );
}

export function authorizationForPrice(
  price: EffectiveCustomerPrice,
  supplier: PriceVersionRecord,
  outputLimit?: string,
): SettlementAuthorization {
  const customerCeilings = price.customerSnapshot?.effective_card.ceilings ?? price.price.ceilings;
  const supplierCeilings = price.supplierSnapshot?.effective_card.ceilings ?? supplier.ceilings;
  const hosted_tools: SettlementAuthorization["hosted_tools"] = {};
  for (const dimension of price.meteredAllowedHostedTools ?? []) {
    const requestLimit = hostedToolCallLimit(price.hostedToolLimits, dimension);
    let limit: bigint | undefined;
    for (const value of [customerCeilings[dimension], supplierCeilings[dimension], requestLimit]) {
      if (value === undefined) continue;
      const count = BigInt(value);
      if (limit === undefined || count < limit) limit = count;
    }
    hosted_tools[dimension] = limit?.toString() ?? null;
  }
  return {
    hosted_tools,
    ...(price.meteredAllowedAttributes && { pricing_attributes: price.meteredAllowedAttributes }),
    ...(outputLimit !== undefined && { output_tokens: outputLimit }),
    ...(price.hostedToolLimits?.total !== undefined && {
      total_tool_calls: price.hostedToolLimits.total,
    }),
  };
}

export function authorizeMeasurement(
  customer: EffectiveCustomerPrice,
  measurement: ReservationMeasurement,
): ReservationMeasurement {
  const authorizedHostedTools = customer.meteredAllowedHostedTools ?? null;
  const maxToolCalls: ReservationMeasurement["maxToolCalls"] = {};
  if (customer.hostedToolLimits && authorizedHostedTools) {
    for (const dimension of authorizedHostedTools) {
      const cap = hostedToolCallLimit(customer.hostedToolLimits, dimension);
      if (cap !== undefined) maxToolCalls[dimension] = cap;
    }
  }
  return {
    ...measurement,
    authorizedHostedTools,
    maxToolCalls,
    maxTotalToolCalls: customer.hostedToolLimits?.total,
  };
}

export function validateProviderPrice(
  max: NonNullable<ProviderRoutingPreferences["maxPrice"]>,
  customer: EffectiveCustomerPrice,
): void {
  const snapshot = customer.customerSnapshot;
  const card = snapshot?.effective_card;
  const rates = card?.rates ?? customer.price.rates;
  const multiplier = snapshot?.combined_multiplier ?? { numerator: "1", denominator: "1" };
  const atoms = 10n ** BigInt(AMOUNT_DECIMALS);
  const dimensions = [
    ["prompt", "input_tokens", 1_000_000n],
    ["completion", "output_tokens", 1_000_000n],
    ["request", "requests", 1n],
    ["image", "images", 1n],
  ] as const satisfies ReadonlyArray<readonly [keyof typeof max, Dimension, bigint]>;

  for (const [field, dim, units] of dimensions) {
    const limit = max[field];
    if (!limit) continue;
    const tiers = card?.cliff?.tiers ?? [undefined];
    const baseRates = card?.progressive?.[dim]?.map((band) => band.rate) ?? [rates[dim]];
    const candidates: (Rational | undefined)[] = tiers.flatMap((tier) => {
      const override = tier?.rates[dim];
      return override ? [override] : baseRates;
    });
    if (dim === "output_tokens") {
      candidates.push(...tiers.map((tier) => tier?.reasoning_rate ?? card?.reasoning_rate));
    }
    const denominator = BigInt(multiplier.denominator) * atoms * BigInt(limit.numerator);
    const numerator = BigInt(multiplier.numerator) * units * BigInt(limit.denominator);
    if (
      candidates.some(
        (rate) =>
          rate && BigInt(rate.numerator) * numerator > BigInt(rate.denominator) * denominator,
      )
    ) {
      throw new GatewayError(
        422,
        "price_limit_exceeded",
        `Provider exceeds the requested ${field} price limit`,
      );
    }
  }
}
