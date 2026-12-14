import { parseAtoms, UUID_PATTERN } from "./funds.ts";
import type { StoredSupplierHoldEntry } from "./supplier-reservations.ts";
import type { SQL } from "bun";
import {
  hasMessagePricingMismatch,
  missingPartitionEvidence,
  usageAuthorizationViolation,
} from "@gateway/ai";
import type { SettlementAuthorization } from "./types.ts";
import type { Usage } from "@gateway/ai/values";
import { getCompiledPricing, prepareFlatProviderUsage, type Pricing } from "@gateway/kernel";

export function completeFlatReceiptUsage(usage: Usage, pricing: Pricing): Usage | undefined {
  try {
    const completed = prepareFlatProviderUsage(usage, pricing);
    return getCompiledPricing(pricing).entries.every(
      ({ dimension }) => completed[dimension] !== undefined,
    )
      ? completed
      : undefined;
  } catch {
    return undefined;
  }
}

export async function receiptUsageAuthorized(
  tx: SQL,
  requestId: string,
  attemptId: string,
  usage: Usage,
  authorization: SettlementAuthorization,
  requiresProviderUsage: boolean,
): Promise<boolean> {
  const [record] = await tx<
    {
      sent: string | null;
      attributes: Record<string, string> | null;
      tool_calls: number | null;
    }[]
  >`
    SELECT details->>'sent_output_tokens' AS sent, details->'upstream_pricing_attributes' AS attributes,
      details->'upstream_hosted_tool_calls' AS tool_calls
    FROM public.inference_attempt_diagnostics
    WHERE attempt_id = ${attemptId} AND request_id = ${requestId}
  `;
  if (authorization.cache_evidence === "required" && missingPartitionEvidence(usage).length)
    return false;
  const sent = record?.sent;
  try {
    if (
      typeof record?.tool_calls === "number" &&
      authorization.total_tool_calls !== undefined &&
      record.tool_calls > authorization.total_tool_calls
    )
      return false;
    if (
      hasMessagePricingMismatch(record?.attributes ?? undefined, authorization.pricing_attributes)
    )
      return false;
    if (!requiresProviderUsage) return true;
    if (
      sent &&
      /^[0-9]{1,38}$/.test(sent) &&
      (authorization.output_tokens === undefined ||
        BigInt(sent) < BigInt(authorization.output_tokens))
    ) {
      return !usageAuthorizationViolation(usage, { ...authorization, output_tokens: sent });
    }
    return !usageAuthorizationViolation(usage, authorization);
  } catch {
    return false;
  }
}

export function hasValidPriceAdjustment(
  adjustment: unknown,
): adjustment is NonNullable<StoredSupplierHoldEntry["customer_price_adjustment"]> {
  if (typeof adjustment !== "object" || adjustment === null || Array.isArray(adjustment))
    return false;
  const { override_id, discount_numerator, discount_denominator } = adjustment as Record<
    string,
    unknown
  >;
  if (override_id !== null && (typeof override_id !== "string" || !UUID_PATTERN.test(override_id)))
    return false;
  if (
    discount_numerator !== null &&
    (typeof discount_numerator !== "string" || (parseAtoms(discount_numerator) ?? 0n) <= 0n)
  )
    return false;
  if (
    discount_denominator !== null &&
    (typeof discount_denominator !== "string" || (parseAtoms(discount_denominator) ?? 0n) <= 0n)
  )
    return false;
  return true;
}
