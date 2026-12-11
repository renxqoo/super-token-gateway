import { hostedToolCallLimit, type UsageAuthorization } from "@gateway/ai";
import type { PriceVersionRecord } from "@gateway/ledger";
import type { EffectiveCustomerPrice } from "../pricing.ts";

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
