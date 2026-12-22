import { type CurrencyCode, type SettlementCurrency } from '@gateway/kernel'
import { type CreatedCursor } from './billing'
import { http } from './client'
import { segment, type JsonObject } from './shared'

export type PaymentProvider = 'stripe' | 'alipay' | 'wechat' | 'epay'
export type FiatCurrency = CurrencyCode
export type PlanBillingCycle = 'MONTHLY' | 'YEARLY'
export type PlanResetInterval = 'DAILY' | 'MONTHLY'
export type SubscriptionStatus = 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED'
export type PaymentOrderKind = 'TOPUP' | 'SUBSCRIPTION'
export type PaymentOrderStatus =
  | 'PENDING'
  | 'PAID'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'CHARGEBACK'
  | 'FAILED'
  | 'EXPIRED'
export type InvoiceStatus = 'ISSUED' | 'VOID'
export type ReferralTriggerType = 'FIRST_TOPUP' | 'TOPUP' | 'USAGE'

export type PlanRecord = {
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

export type SubscriptionRecord = {
  id: string
  organization_id: string
  plan_id: string
  plan_code: string
  plan_name: string
  currency: SettlementCurrency
  status: SubscriptionStatus
  allowance_atoms: string
  remaining_atoms: string
  period_start: string
  period_end: string
  next_allowance_reset_at: string
  external_subscription_id: string | null
  updated_at: string
}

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
  fx_rate_version_id?: string | null
  fx_rate_snapshot?: string | null
  refunded_fiat_cents: number
  refunded_credit_atoms: string
  status: PaymentOrderStatus
  checkout_url: string | null
  paid_at: string | null
  created_at: string
}

export type InvoiceRecord = {
  id: string
  organization_id: string
  payment_order_id: string
  invoice_number: string
  currency: FiatCurrency
  amount_cents: number
  status: InvoiceStatus
  billing_profile: JsonObject
  external_pdf_url: string | null
  issued_at: string
}

export type RedeemResult = {
  code_id: string
  organization_id: string
  wallet_grant_id: string
  currency: SettlementCurrency
  grant_atoms: string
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

export type ReferralSummaryResponse = {
  referral_code: string
  currency: SettlementCurrency
  total_referrals: number
  total_reward_atoms: string
  clawed_back_atoms: string
  total_clawed_back_atoms: string
  rewards: ReferralReward[]
}

export type PaymentProviderCapability = {
  id: PaymentProvider
  name: string
  enabled: boolean
  supported_fiat_currencies: string[]
}

export type PaymentProvidersResponse = {
  providers: PaymentProviderCapability[]
  enabled_providers: PaymentProvider[]
}

export type CancelSubscriptionResult = {
  subscription_id: string
  status: 'CANCELLED'
  expired_atoms: string
  transaction_id: string
  balance_version: string
  available_atoms: string
}

const orgBase = (orgId: string) => `/orgs/${segment(orgId)}`

export const commerceApi = {
  listPaymentProviders: () =>
    http.get<PaymentProvidersResponse>('/payments/providers'),
  listPlans: (query?: { currency?: SettlementCurrency }) =>
    http.get<{ items: PlanRecord[] }>('/plans', query),
  getSubscription: (orgId: string) =>
    http.get<{ subscription: SubscriptionRecord | null }>(
      `${orgBase(orgId)}/subscription`
    ),
  cancelSubscription: (orgId: string, body?: { reason?: string }) =>
    http.post<CancelSubscriptionResult>(
      `${orgBase(orgId)}/subscription/cancel`,
      body ?? {}
    ),
  createTopupOrder: (
    orgId: string,
    body: {
      provider: PaymentProvider
      fiat_currency: FiatCurrency
      fiat_amount_cents: number
      return_url?: string
      cancel_url?: string
    }
  ) =>
    http.post<{ order: PaymentOrder; checkout_url: string }>(
      `${orgBase(orgId)}/orders/topup`,
      body
    ),
  createSubscriptionOrder: (
    orgId: string,
    body: {
      plan_id: string
      provider: PaymentProvider
      return_url?: string
      cancel_url?: string
    }
  ) =>
    http.post<{ order: PaymentOrder; checkout_url: string }>(
      `${orgBase(orgId)}/orders/subscription`,
      body
    ),
  listOrders: (
    orgId: string,
    query?: {
      limit?: number
      status?: PaymentOrderStatus
      before_created_at?: string
      before_id?: string
    }
  ) =>
    http.get<{
      items: PaymentOrder[]
      next_cursor: CreatedCursor | null
    }>(`${orgBase(orgId)}/orders`, query),
  listInvoices: (
    orgId: string,
    query?: {
      status?: InvoiceStatus
      from?: string
      to?: string
      limit?: number
      before_issued_at?: string
      before_id?: string
    }
  ) =>
    http.get<{ items: InvoiceRecord[] }>(`${orgBase(orgId)}/invoices`, query),
  exportInvoicesCsv: (orgId: string, query?: { from?: string; to?: string }) =>
    http.getText(`${orgBase(orgId)}/invoices/export.csv`, query),
  claimRedeemCode: (orgId: string, body: { code: string }) =>
    http.post<RedeemResult>(`${orgBase(orgId)}/redeem`, body),
  getReferrals: (orgId: string, query?: { limit?: number }) =>
    http.get<ReferralSummaryResponse>(`${orgBase(orgId)}/referrals`, query),
}
