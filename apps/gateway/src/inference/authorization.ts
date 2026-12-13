import { hostedToolCallLimit, type UsageAuthorization } from "@gateway/ai";
import { isConversationalOperation, type Operation } from "@gateway/ai/values";
import type { ReservationOutputBound, ReservationMeasurement } from "@gateway/kernel";
import type { PriceVersionRecord } from "@gateway/ledger";
import type { EffectiveCustomerPrice } from "../pricing.ts";

export function reservationAuthorization(
  customer: EffectiveCustomerPrice,
  supplier: PriceVersionRecord,
  operation: Operation,
  bound: ReservationOutputBound | undefined,
) {
  const outputLimit =
    typeof bound === "number" &&
    (isConversationalOperation(operation) || operation === "completions")
      ? String(bound)
      : undefined;
  return {
    usageAuthorization: authorizationForPrice(customer, supplier, outputLimit),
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
): UsageAuthorization {
  const customerCeilings = price.customerSnapshot?.effective_card.ceilings ?? price.price.ceilings;
  const supplierCeilings = price.supplierSnapshot?.effective_card.ceilings ?? supplier.ceilings;
  const hosted_tools: UsageAuthorization["hosted_tools"] = {};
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
