import { type Operation } from '@gateway/ai/values'
import { type SettlementCurrency } from '@gateway/kernel'
import { http } from './client'
import { segment } from './shared'

export type WalletGrantSource =
  | 'SIGNUP_BONUS'
  | 'TOPUP_BONUS'
  | 'REDEEM_CODE'
  | 'REFERRAL_REWARD'
  | 'ADMIN_GRANT'

export type WalletTransactionKind =
  | 'TOPUP'
  | 'USAGE_BATCH'
  | 'CHARGE_REFUND'
  | 'REFUND'
  | 'CHARGEBACK'
  | 'GRANT_CREDIT'
  | 'GRANT_EXPIRE'
  | 'SUBSCRIPTION_GRANT'
  | 'SUBSCRIPTION_RESET'
  | 'SUBSCRIPTION_EXPIRE'
  | 'REDEEM'
  | 'REFERRAL_REWARD'
  | 'REFERRAL_CLAWBACK'
  | 'ADMIN_ADJUST'

export type UsageChargeStatus = 'SETTLED' | 'ERROR'

export type WalletGrant = {
  id: string
  organization_id: string
  currency: SettlementCurrency
  source: WalletGrantSource
  initial_atoms: string
  remaining_atoms: string
  expires_at: string | null
  expired_at: string | null
  reference_id: string | null
  created_at: string
}

export type ClientWallet = {
  organization_id: string
  currency: SettlementCurrency
  cash_atoms: string
  grant_atoms: string
  grant_remaining_atoms: string
  subscription_atoms: string
  subscription_remaining_atoms: string
  available_atoms: string
  reserved_atoms: string
  frozen_debt: boolean
  debt_atoms: string
  balance_version: string
  updated_at: string
  grants: WalletGrant[]
}

export type WalletTransaction = {
  id: string
  organization_id: string
  idempotency_key: string
  kind: WalletTransactionKind
  currency: SettlementCurrency
  sub_delta_atoms: string
  grant_delta_atoms: string
  cash_delta_atoms: string
  grant_breakdown: { grant_id: string; delta_atoms: string }[]
  subscription_id: string | null
  reference_type: string | null
  reference_id: string | null
  batch_count?: number
  batch_request_ids?: string[]
  balance_version: string
  created_at: string
}

export type TransactionChargeItem = UsageCharge & {
  model_public_id: string | null
}

export type TransactionChargesResponse = {
  transaction: WalletTransaction
  items: TransactionChargeItem[]
}

export type CreatedCursor = {
  before_created_at: string
  before_id: string
}

export type UsageCharge = {
  id: string
  request_id: string
  created_at: string
  organization_id: string
  api_key_id: string | null
  model_id: string
  operation: Operation
  status: UsageChargeStatus
  input_tokens: string
  output_tokens: string
  cache_read_tokens: string
  cache_write_5m_tokens: string
  cache_write_1h_tokens: string
  reasoning_tokens: string
  media_units: string
  customer_currency: SettlementCurrency
  customer_cost_atoms: string
  sub_deducted_atoms: string
  grant_deducted_atoms: string
  cash_deducted_atoms: string
  refunded_atoms: string
  fx_rate_snapshot: string | null
  latency_ms: number
  ttft_ms: number | null
  error_code: string | null
}

export type UsageDailyRollup = {
  day: string
  organization_id: string
  api_key_id: string | null
  model_id: string
  customer_currency: SettlementCurrency
  request_count: string
  error_count: string
  input_tokens: string
  output_tokens: string
  cache_read_tokens: string
  reasoning_tokens: string
  customer_cost_atoms: string
  refunded_atoms: string
}

export type UsageSummaryTotals = {
  request_count: string
  error_count: string
  gateway_rejected_count?: string
  total_error_count?: string
  input_tokens: string
  output_tokens: string
  customer_cost_atoms: string
  refunded_atoms: string
  net_cost_atoms: string
}

export type UsageSummaryResponse = {
  from: string
  to: string
  items: UsageDailyRollup[]
  totals: UsageSummaryTotals
}

export type UsageChartPoint = {
  bucket: string
  request_count: number
  customer_atoms: string
  customer_decimal: string
  input_tokens: number | string
  output_tokens: number | string
  cached_input_tokens: number | string
  cache_write_tokens?: number | string
  reasoning_tokens: number | string
}

const orgBase = (orgId: string) => `/orgs/${segment(orgId)}`

export const billingApi = {
  getWallet: (orgId: string) =>
    http.get<ClientWallet>(`${orgBase(orgId)}/wallet`),
  listTransactions: (
    orgId: string,
    query?: {
      limit?: number
      kind?: WalletTransactionKind
      before_created_at?: string
      before_id?: string
    }
  ) =>
    http.get<{
      items: WalletTransaction[]
      next_cursor: CreatedCursor | null
    }>(`${orgBase(orgId)}/transactions`, query),
  getTransactionCharges: (orgId: string, txId: string) =>
    http.get<TransactionChargesResponse>(
      `${orgBase(orgId)}/transactions/${segment(txId)}/charges`
    ),
  listUsageCharges: (
    orgId: string,
    query?: {
      from?: string
      to?: string
      limit?: number
      model_id?: string
      api_key_id?: string
      status?: UsageChargeStatus
      before_created_at?: string
      before_id?: string
    }
  ) =>
    http.get<{
      items: UsageCharge[]
      next_cursor: CreatedCursor | null
    }>(`${orgBase(orgId)}/usage`, query),
  getUsageSummary: (
    orgId: string,
    query?: {
      from?: string
      to?: string
      model_id?: string
      api_key_id?: string
    }
  ) => http.get<UsageSummaryResponse>(`${orgBase(orgId)}/usage/summary`, query),
  exportUsageCsv: (orgId: string, query: { from: string; to: string }) =>
    http.getText(`${orgBase(orgId)}/usage/export.csv`, query),
}
