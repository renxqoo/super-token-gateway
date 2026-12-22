import { type SettlementCurrency } from '@gateway/kernel'
import { http } from './client'
import { segment, type KeysetCursor } from './shared'

export type FiatCurrency = string
export type PaymentProvider = 'stripe' | 'alipay' | 'wechat' | 'epay'
export type PaymentOrderKind = 'TOPUP' | 'SUBSCRIPTION'
export type PaymentOrderStatus =
  | 'PENDING'
  | 'PAID'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'CHARGEBACK'
  | 'FAILED'
  | 'EXPIRED'
export type PaymentRefundKind = 'REFUND' | 'CHARGEBACK'
export type PaymentRefundStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED'
export type PlanBillingCycle = 'MONTHLY' | 'YEARLY'
export type PlanResetInterval = 'DAILY' | 'MONTHLY'
export type ReferralTriggerType = 'FIRST_TOPUP' | 'TOPUP' | 'USAGE'

export type PaymentOrder = {
  id: string
  organization_id: string
  kind: PaymentOrderKind
  plan_id: string | null
  provider: PaymentProvider
  external_id: string | null
  fiat_currency: FiatCurrency
  fiat_amount_cents: number
  credit_currency: SettlementCurrency
  credit_atoms: string
  bonus_atoms: string
  refunded_fiat_cents: number
  refunded_credit_atoms: string
  status: PaymentOrderStatus
  checkout_url: string | null
  paid_at: string | null
  created_at: string
}

export type OrderRefundInput = {
  fiat_cents: number
  kind: PaymentRefundKind
  reason: string
  idempotency_key: string
  external_refund_id?: string
}

export type OrderRefundResult = {
  applied: boolean
  refund_id: string
  external_refund_id: string
  order_status: PaymentOrderStatus
  refund_status?: PaymentRefundStatus
  credit_atoms: string
  bonus_clawback_atoms: string
  referral_clawback_atoms: string
  invoice_voided: boolean
}

export type ChargeRefundInput = {
  amount_atoms: string
  reason: string
  idempotency_key: string
}

export type ChargeRefundResult = {
  applied: boolean
  transaction_id: string
  cash_refund_atoms: string
  grant_refund_atoms: string
  refund_grant_id: string | null
  balance_version: string
}

export type WalletAdjustInput = {
  cash_delta_atoms: string
  reason: string
  idempotency_key: string
}

export type WalletAdjustResult = {
  applied: boolean
  transaction_id: string
  audit_log_id: string
  balance_version: string
  cash_atoms: string
  available_atoms: string
  frozen_debt: boolean
}

export type WalletGrantInput = {
  amount_atoms: string
  expires_at?: string | null
  reason: string
  idempotency_key: string
}

export type WalletGrantResult = {
  applied: boolean
  transaction_id: string
  grant_id: string
  balance_version: string
  available_atoms: string
}

export type Plan = {
  id: string
  code: string
  name: string
  currency: SettlementCurrency
  billing_cycle: PlanBillingCycle
  price_fiat_cents: number
  price_fiat_currency: FiatCurrency
  allowance_atoms: string
  reset_interval: PlanResetInterval
  stripe_price_id: string | null
  enabled: boolean
  created_at: string
}

export type CreatePlanInput = {
  code: string
  name: string
  currency: SettlementCurrency
  billing_cycle: PlanBillingCycle
  price_fiat_cents: number
  price_fiat_currency: FiatCurrency
  allowance_atoms: string
  reset_interval: PlanResetInterval
  stripe_price_id?: string | null
  enabled?: boolean
}

export type UpdatePlanInput = {
  name?: string
  price_fiat_cents?: number
  allowance_atoms?: string
  reset_interval?: PlanResetInterval
  stripe_price_id?: string | null
  enabled?: boolean
}

export type RedeemCode = {
  id: string
  code_prefix: string
  currency: SettlementCurrency
  grant_atoms: string
  expires_at: string | null
  max_uses: number
  used_count: number
  created_at: string
}

export type CreateRedeemCodeInput = {
  code?: string
  currency: SettlementCurrency
  grant_atoms: string
  expires_at?: string | null
  max_uses: number
}

export type CreateRedeemCodeResult = {
  code: string
  redeem_code: RedeemCode
}

export type RedeemCodeClaim = {
  code_id: string
  organization_id: string
  organization_name: string
  organization_slug: string
  wallet_grant_id: string
  currency: SettlementCurrency
  grant_atoms: string
  remaining_atoms: string
  claimed_at: string
}

export type ReferralReward = {
  id: string
  referrer_org_id: string
  referee_org_id: string
  trigger_type: ReferralTriggerType
  trigger_id: string
  currency: SettlementCurrency
  reward_atoms: string
  clawed_back_atoms: string
  wallet_grant_id: string
  created_at: string
}

export const billingApi = {
  listOrders: (query?: {
    organization_id?: string
    status?: PaymentOrderStatus
    provider?: PaymentProvider
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{ items: PaymentOrder[]; next_cursor: KeysetCursor | null }>(
      '/orders',
      query
    ),
  refundOrder: (orderId: string, body: OrderRefundInput) =>
    http.post<OrderRefundResult>(`/orders/${segment(orderId)}/refund`, body),
  refundCharge: (chargeId: string, body: ChargeRefundInput) =>
    http.post<ChargeRefundResult>(`/charges/${segment(chargeId)}/refund`, body),
  adjustOrgWallet: (orgId: string, body: WalletAdjustInput) =>
    http.post<WalletAdjustResult>(
      `/orgs/${segment(orgId)}/wallet/adjust`,
      body
    ),
  grantOrgWallet: (orgId: string, body: WalletGrantInput) =>
    http.post<WalletGrantResult>(`/orgs/${segment(orgId)}/wallet/grant`, body),
  listPlans: () => http.get<{ items: Plan[] }>('/plans'),
  createPlan: (body: CreatePlanInput) =>
    http.post<{ plan: Plan }>('/plans', body),
  updatePlan: (planId: string, body: UpdatePlanInput) =>
    http.patch<{ plan: Plan }>(`/plans/${segment(planId)}`, body),
  listRedeemCodes: () => http.get<{ items: RedeemCode[] }>('/redeem-codes'),
  listRedeemCodeClaims: (codeId: string) =>
    http.get<{ items: RedeemCodeClaim[] }>(
      `/redeem-codes/${segment(codeId)}/claims`
    ),
  createRedeemCode: (body: CreateRedeemCodeInput) =>
    http.post<CreateRedeemCodeResult>('/redeem-codes', body),
  listReferrals: (query?: { referrer_org_id?: string; limit?: number }) =>
    http.get<{ items: ReferralReward[] }>('/referrals', query),
}
