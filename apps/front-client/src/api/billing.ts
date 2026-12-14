import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'

export type WalletLot = {
  id: string
  external_ref: string
  kind: string
  priority: number
  models: string[] | null
  operations: string[] | null
  expires_at: string | null
  created_at: string
  issued_atoms: string
  available_atoms: string
  reserved_atoms: string
  spent_atoms: string
  expired_atoms: string
  adjusted_atoms: string
}

export type ClientWallet = {
  reservation_breakdown?: {
    executing_atoms: string
    pending_atoms: string
    other_atoms: string
  }
  billing_account_id: string
  synced?: boolean
  currency: string
  policy?: string
  available_atoms: string
  available_decimal?: string
  reserved_atoms: string
  reserved_decimal?: string
  spent_atoms: string
  spent_decimal?: string
  expired_atoms?: string
  debt_atoms?: string
  credit_limit_atoms?: string
  credit_reserved_atoms?: string
  enterprise_managed?: boolean
  enterprise_total_available_atoms?: string
  enterprise_total_available_decimal?: string
  assignable_atoms?: string
  allocated_atoms?: string
  member_available_atoms?: string
  member_reserved_atoms?: string
  self_member_available_atoms?: string
  self_member_available_decimal?: string
  self_member_reserved_atoms?: string
  self_member_reserved_decimal?: string
  self_member_spent_atoms?: string
  self_member_spent_decimal?: string
  lots?: WalletLot[]
} & JsonObject

export type CustomerCharge = {
  id: string
  request_id: string
  model: string
  operation: string
  outcome: string
  currency: string
  customer_atoms: string
  customer_decimal?: string
  funded_atoms?: string
  debt_atoms?: string
  refunded_atoms: string
  net_customer_atoms: string
  api_key_id?: string | null
  member_id?: string | null
  member_name?: string | null
  member_email?: string | null
  usage?: JsonObject
  created_at: string
}

export type CustomerTransaction = {
  id: string
  kind: string
  currency: string
  amount_atoms: string
  amount_decimal?: string
  external_ref?: string | null
  reason?: string | null
  created_at: string
}

export type CustomerAsyncTask = {
  id: string
  request_id: string
  model: string
  operation: string
  status?: string
  state?: string
  created_at: string
  updated_at?: string
} & JsonObject

export type BillingExplanation = {
  hold_state: string
  currency: string
  reserved_atoms: string
  charged_atoms: string | null
  released_atoms: string
  refunded_atoms: string
  net_atoms: string | null
  reason: 'usage_missing' | 'usage_incomplete' | 'pending_review' | null
  customer_deadline_at: string | null
  delivery: 'pending' | 'completed' | 'review' | 'failed' | 'unconfirmed' | null
  review_decision: string | null
}

export type CustomerRequestLog = {
  budget_rejection?: {
    currency: string
    available_atoms: string
    requested_atoms: string
    minimum_atoms: string
    minimum_output_tokens: number
    requested_output_tokens: number
    affordable_output_tokens: number
  }
  billing_explanation?: BillingExplanation
  request_id: string
  billing_request_id: string | null
  response_id?: string | null
  billing_account_id: string
  api_key_id: string | null
  model: string | null
  operation: string | null
  channel?: string | null
  started_at: string | null
  duration_ms: number | null
  status: number | null
  error_code: string | null
  error_message: string | null
  app_referer?: string | null
  app_title?: string | null
  tags?: string[]
}

export type UsageSummary = {
  currency: string
  request_count: number
  customer_atoms: string
  customer_decimal: string
  input_tokens: number | string
  output_tokens: number | string
  cached_input_tokens: number | string
  cache_write_tokens?: number | string
  reasoning_tokens: number | string
}

export type UsageTimeseriesPoint = {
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

export type UsageByKeyRow = {
  api_key_id: string | null
  key_name: string | null
  key_prefix: string | null
  request_count: number
  customer_atoms: string
  customer_decimal: string
  input_tokens: number | string
  output_tokens: number | string
  cached_input_tokens: number | string
  cache_write_tokens?: number | string
  reasoning_tokens: number | string
}

export type UsageByModelRow = {
  model: string
  operation: string
  request_count: number
  customer_atoms: string
  customer_decimal: string
  input_tokens: number | string
  output_tokens: number | string
  cached_input_tokens: number | string
  cache_write_tokens?: number | string
  reasoning_tokens: number | string
}

export type UsageByMemberRow = {
  user_id: string
  display_name?: string | null
  email?: string | null
  model?: string
  model_count?: string | number
  bucket_day?: string
  request_count: string | number
  customer_atoms: string
  customer_decimal?: string
  input_tokens: string | number
  output_tokens: string | number
  cached_input_tokens?: string | number
  cache_write_tokens?: string | number
  reasoning_tokens?: string | number
}

export type AlertRule = {
  id: string
  billingAccountId: string
  kind: 'LOW_BALANCE' | 'DAILY_SPEND'
  thresholdAtoms: string
  enabled: boolean
  webhookConfigured: boolean
  lastTriggeredAt: string | null
  createdAt: string
  updatedAt: string
}

export type AlertDelivery = {
  id: string
  ruleId: string
  status: string
  attempts: number
  lastHttpStatus: number | null
  deliveredAt: string | null
  payload: JsonObject
  createdAt: string
}

const acctBase = (id: string) => `/billing-accounts/${segment(id)}`

export const billingApi = {
  getWallet: (billingAccountId: string) =>
    http.get<ClientWallet>(`${acctBase(billingAccountId)}/wallet`),
  listTransactions: (
    billingAccountId: string,
    query?: Partial<PageQuery> & { kind?: string; from?: string; to?: string }
  ) =>
    http.get<OffsetPage<CustomerTransaction>>(
      `${acctBase(billingAccountId)}/transactions`,
      query
    ),
  listCharges: (
    billingAccountId: string,
    query?: Partial<PageQuery> & {
      request_id?: string
      api_key_id?: string
      member_id?: string
      outcome?: string
      from?: string
      to?: string
    }
  ) =>
    http.get<OffsetPage<CustomerCharge>>(
      `${acctBase(billingAccountId)}/charges`,
      query
    ),
  getChargeByRequest: (billingAccountId: string, requestId: string) =>
    http.get<CustomerCharge>(
      `${acctBase(billingAccountId)}/charges/by-request/${segment(requestId)}`
    ),
  listTasks: (billingAccountId: string, query?: Partial<PageQuery>) =>
    http.get<OffsetPage<CustomerAsyncTask>>(
      `${acctBase(billingAccountId)}/tasks`,
      query
    ),
  listRequestLogs: (
    billingAccountId: string,
    query?: {
      limit?: number
      request_id?: string
      model?: string
      outcome?: string
      tag?: string
      before_started_at?: string
      before_request_id?: string
    }
  ) =>
    http.get<{
      items: CustomerRequestLog[]
      next_cursor: {
        before_started_at: string
        before_request_id: string
      } | null
    }>(`${acctBase(billingAccountId)}/request-logs`, query),
  exportCsv: (
    billingAccountId: string,
    type: 'charges' | 'transactions',
    query?: {
      from?: string
      to?: string
      outcome?: string
      kind?: string
      request_id?: string
    }
  ) => http.getText(`${acctBase(billingAccountId)}/export`, { type, ...query }),
  getUsageSummary: (
    billingAccountId: string,
    query?: { from?: string; to?: string }
  ) =>
    http.get<UsageSummary>(
      `${acctBase(billingAccountId)}/usage/summary`,
      query
    ),
  getUsageTimeseries: (
    billingAccountId: string,
    query?: { granularity?: 'day' | 'hour'; from?: string; to?: string }
  ) =>
    http.get<{
      granularity: string
      currency: string
      items: UsageTimeseriesPoint[]
    }>(`${acctBase(billingAccountId)}/usage/timeseries`, query),
  getUsageByKey: (
    billingAccountId: string,
    query?: Partial<PageQuery> & { from?: string; to?: string; search?: string }
  ) =>
    http.get<OffsetPage<UsageByKeyRow> & { currency: string }>(
      `${acctBase(billingAccountId)}/usage/by-key`,
      query
    ),
  getUsageByModel: (
    billingAccountId: string,
    query?: Partial<PageQuery> & { from?: string; to?: string }
  ) =>
    http.get<OffsetPage<UsageByModelRow> & { currency: string }>(
      `${acctBase(billingAccountId)}/usage/by-model`,
      query
    ),
  getUsageByMember: (
    billingAccountId: string,
    query?: Partial<PageQuery> & {
      from?: string
      to?: string
      search?: string
      group_by?: 'member' | 'detail'
    }
  ) =>
    http.get<
      OffsetPage<UsageByMemberRow> & { currency: string; group_by?: string }
    >(`${acctBase(billingAccountId)}/usage/by-member`, query),
  listAlerts: (billingAccountId: string) =>
    http.get<{ rules: AlertRule[]; recent_deliveries: AlertDelivery[] }>(
      `${acctBase(billingAccountId)}/alerts`
    ),
  createAlert: (
    billingAccountId: string,
    body: {
      kind: 'LOW_BALANCE' | 'DAILY_SPEND'
      threshold_atoms: string
      webhook_url?: string | null
      enabled?: boolean
    }
  ) => http.post<AlertRule>(`${acctBase(billingAccountId)}/alerts`, body),
  updateAlert: (
    billingAccountId: string,
    ruleId: string,
    body: {
      threshold_atoms?: string
      webhook_url?: string | null
      enabled?: boolean
    }
  ) =>
    http.patch<AlertRule>(
      `${acctBase(billingAccountId)}/alerts/${segment(ruleId)}`,
      body
    ),
  deleteAlert: (billingAccountId: string, ruleId: string) =>
    http.delete<JsonObject>(
      `${acctBase(billingAccountId)}/alerts/${segment(ruleId)}`
    ),
  testAlert: (billingAccountId: string, ruleId: string) =>
    http.post<JsonObject>(
      `${acctBase(billingAccountId)}/alerts/${segment(ruleId)}/test`
    ),
}
