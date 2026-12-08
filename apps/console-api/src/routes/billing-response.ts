import { customerAsyncTaskResult } from "@gateway/contracts";
import { AMOUNT_DECIMALS } from "@gateway/kernel";
import { enrichChargeAmountDecimals, safeFormatAtoms } from "./shared.ts";

export function sanitizeCustomerCharge(raw: Record<string, unknown>, billingAccountId: string) {
  return {
    id: raw.id,
    request_id: raw.requestId,
    billing_account_id: billingAccountId,
    api_key_id: raw.apiKeyId ?? null,
    ...(typeof raw.memberId === "string" ? { member_id: raw.memberId } : {}),
    model: raw.model,
    operation: raw.operation,
    currency: raw.currency,
    billing_price_id: raw.billingPriceId ?? undefined,
    pricing_override_id: raw.pricingOverrideId ?? null,
    discount_numerator: raw.discountNumerator ?? null,
    discount_denominator: raw.discountDenominator ?? null,
    usage: raw.usage,
    ...enrichChargeAmountDecimals(raw),
    outcome: raw.outcome,
    created_at: raw.createdAt,
  };
}

export function sanitizeCustomerTransaction(
  raw: Record<string, unknown>,
  billingAccountId: string,
) {
  const amountAtoms = String(raw.amount_atoms ?? "0");
  const payload =
    raw.payload && typeof raw.payload === "object" ? (raw.payload as Record<string, unknown>) : {};
  const receipt =
    raw.receipt && typeof raw.receipt === "object" ? (raw.receipt as Record<string, unknown>) : {};
  return {
    id: raw.id,
    billing_account_id: billingAccountId,
    charge_id: raw.charge_id ?? null,
    kind: raw.kind,
    lot_kind: payload.kind ?? payload.lot_kind ?? receipt.kind ?? null,
    external_ref: raw.external_ref,
    currency: raw.currency,
    scale: AMOUNT_DECIMALS,
    amount_atoms: amountAtoms,
    amount_decimal: safeFormatAtoms(amountAtoms),
    reason: raw.reason ?? "",
    created_at: raw.created_at,
  };
}

export function sanitizeCustomerAsyncTask(raw: Record<string, unknown>, billingAccountId: string) {
  return {
    id: raw.id,
    request_id: raw.request_id,
    charge_id: raw.charge_id,
    billing_account_id: billingAccountId,
    api_key_id: raw.api_key_id,
    model: raw.model,
    operation: raw.operation,
    status: raw.status,
    user_cancelled: raw.user_cancelled,
    failure_category: raw.failure_category,
    refund_eligibility: raw.refund_eligibility,
    refund_id: raw.refund_id,
    result_json: customerAsyncTaskResult(raw.status, raw.result_json),
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    completed_at: raw.completed_at,
  };
}
