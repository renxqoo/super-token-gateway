import { AxiosError } from 'axios'
import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject, type SyncedRow } from './shared'

export type WalletPolicy = 'GIFT_FIRST' | 'CASH_FIRST' | 'EARLIEST_EXPIRY'

export type BillingAccount = SyncedRow & {
  id: string
  orgId: string
  gatewayBillingAccountId: string
  name: string
  currency: string
  rpm: number
  tpm: number
  concurrency: number
  developerKeySpendLimitAtoms: string | null
  developerMaxActiveKeys: number | null
  customerGroupId: string | null
  enabled: boolean
  enterpriseManaged: boolean
  gatewaySynced: boolean
}

type BillingAccountInput = {
  name: string
  rpm: number
  tpm: number
  concurrency: number
  customer_group_id: string | null
  developer_key_spend_limit_atoms: string | null
  developer_max_active_keys: number | null
  enabled: boolean
}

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
}

export type Wallet = {
  billing_account_id: string
  synced: boolean
  currency: string
  policy: WalletPolicy
  credit_policy_version: string
  manual_frozen: boolean
  evidence_disputed: boolean
  freeze_reason: string | null
  available_atoms: string
  reserved_atoms: string
  spent_atoms: string
  expired_atoms: string
  debt_atoms: string
  credit_limit_atoms: string
  credit_reserved_atoms: string
  lots?: WalletLot[]
}

type CreditInput = {
  external_ref: string
  amount_decimal: string
  reason?: string
}

type GrantInput = CreditInput & {
  priority?: number
  expires_at?: string
  models?: string[]
  operations?: string[]
}

type DeltaInput = {
  external_ref: string
  delta_decimal: string
  reason: string
}

type DefaultCreditPolicy = {
  default_credit_limit_atoms: string
  default_credit_limit_decimal: string
  default_wallet_policy: WalletPolicy
  updated_by: string | null
  updated_at: string | null
}

export type CreditBatchInput = {
  scope: 'ALL_BILLING_ACCOUNTS' | 'ORGANIZATION' | 'USER' | 'BILLING_ACCOUNTS'
  org_id?: string
  user_id?: string
  billing_account_ids?: string[]
  only_default_billing_account?: boolean
  credit_limit_decimal: string
  policy?: WalletPolicy
  dry_run: boolean
  reason: string
}

export type CreditBatchItem = {
  billing_account_id: string
  org_id: string
  name: string
  currency: string
  ok?: boolean
  error?: string
  current_credit_limit_atoms?: string
  next_credit_limit_atoms?: string
  current_debt_atoms?: string
  current_policy?: WalletPolicy
  next_policy?: WalletPolicy
  will_freeze_due_to_debt?: boolean
  credit_limit_atoms?: string
  debt_atoms?: string
  freeze_reason?: string | null
}

export type CreditBatchResult = {
  dry_run: boolean
  scope: CreditBatchInput['scope']
  matched_count: number
  updated_count: number
  failed_count: number
  items: CreditBatchItem[]
}

export type Charge = {
  id: string
  request_id: string
  billing_account_id: string
  wallet_id: string
  api_key_id: string | null
  channel_id: string | null
  model: string
  operation: string
  currency: string
  supplier_currency: string | null
  billing_price_id?: string
  cost_version_id: string | null
  usage: JsonObject | null
  customer_atoms: string
  funded_atoms: string
  debt_atoms: string
  refunded_atoms: string
  net_revenue_atoms: string
  supplier_cost_atoms: string
  gross_margin_atoms: string | null
  outcome: string
  created_at: string
}

export type Transaction = {
  id: string
  side: 'CUSTOMER' | 'SUPPLIER'
  entity_id: string
  billing_account_id: string | null
  charge_id: string | null
  account_id: string | null
  kind: string
  external_ref: string
  amount_atoms: string
  currency: string
  reason: string
  payload: JsonObject
  receipt: JsonObject
  created_at: string
}

export type LedgerEntry = {
  journal_id: string
  ordinal: number
  created_at: string
  side: 'CUSTOMER' | 'SUPPLIER'
  entity_id: string
  request_id: string | null
  reference: string
  kind: string
  currency: string
  account: string
  atoms: string
}

export type SupplierHold = {
  attempt_id: string
  account_id: string
  channel_id: string
  currency: string
  held_atoms: string
  state: string
  cost_version_id?: string
  provider_request_id?: string
  resolution?: unknown
  overrun?: {
    state: 'PENDING' | 'REVIEWED'
    supplier_cost_atoms: string
    excess_atoms: string
    confirmed_cost_atoms?: string
    evidence_ref?: string
  }
}

export type Hold = {
  requestId: string
  billing_account_id: string
  walletId: string
  apiKeyId: string | null
  enterpriseMemberId: string | null
  operation: string
  model: string
  heldAtoms: string
  creditAtoms: string
  supplierLeaseId: string | null
  supplierHolds: SupplierHold[] | null
  state: 'HELD' | 'SETTLED' | 'RELEASED' | 'UNKNOWN' | 'CONFLICT'
  expiresAt: string
  createdAt: string
  closedAt: string | null
  reconciliationStartedAt: string | null
}

type RequestBilling = {
  hold: Hold | null
  charge: Charge | null
  entries: LedgerEntry[]
}

type ResolveRequestInput =
  | { action: 'RELEASE'; reason: string }
  | {
      action: 'SETTLE'
      reason: string
      billing_price_id: string
      usage?: Record<string, string>
      supplier_cost_atoms: string
      supplier_cost_version_id?: string
    }

type ResolveAttemptInput = {
  reason: string
  evidence_ref: string
} & (
  | { action: 'RELEASE' }
  | { action: 'SETTLE' | 'CONFIRM_OVERRUN'; supplier_cost_atoms: string }
)

export type AsyncTask = {
  id: string
  request_id: string
  charge_id: string | null
  billing_account_id: string
  channel_id: string | null
  model: string
  operation: string
  status: string
  user_cancelled: boolean
  upstream_billed: boolean | null
  failure_category: string | null
  refund_eligibility: string
  refund_id: string | null
  result_json: unknown
  created_at: string
  updated_at: string
  completed_at: string | null
}

export type ReconciliationCase = {
  request_id: string
  billing_account_id: string
  model: string
  operation: string
  state: string
  created_at: string
  held_atoms: string
  supplier_holds: SupplierHold[] | null
  waived_at: string | null
  receipts: {
    attempt_id: string
    state: string
    result: string | null
    evidence_ref: string
  }[]
}

export type ReconciliationPolicyInput = {
  billing_account_id: string | null
  channel_id: string
  supplier_currency: string
  enabled: boolean
  include_historical: boolean
  age_seconds: number
  max_customer_decimal: string
  limit_decimal: string
}

export type Conservation = {
  ok: boolean
  unbalanced_journals: number
  broken_lots: number
  wallet_mismatches: number
  reservation_mismatches: number
  customer_ledger_mismatches: number
  supplier_ledger_mismatches: number
  open_holds: number
  unknown_holds: number
}

export type EnterpriseOverrun = {
  request_id: string
  billing_account_id: string
  member_id: string
  currency: string
  authorized_atoms: string
  actual_atoms: string
  overrun_atoms: string
  created_at: string
}

type SummaryAmounts = {
  currency: string
  charge_count: number
  customer_billed_atoms: string
  customer_refunded_atoms: string
  net_customer_revenue_atoms: string
  supplier_cost_atoms: string | null
  gross_margin_atoms: string | null
  unconverted_supplier_currencies?: string[]
}

export type SummaryCurrency = SummaryAmounts & {
  moderation_absorbed_count: number
  customer_funded_atoms: string
  customer_debt_atoms: string
  cash_topup_atoms: string
  grant_issued_atoms: string
  customer_adjustment_net_atoms: string
  supplier_recharge_atoms: string
  supplier_adjustment_net_atoms: string
}

export type SummaryDimension = SummaryAmounts & { key: string }

type FinanceSummary = {
  by_currency: SummaryCurrency[]
  by_model: SummaryDimension[]
  by_billing_account: SummaryDimension[]
  by_channel: SummaryDimension[]
}

type Filters = { [key: string]: string | number | undefined }

const accountPath = (id: string) => `/finance/billing-accounts/${segment(id)}`
const requestPath = (id: string) => `/finance/requests/${segment(id)}`

function readConservation(status: number | undefined, data: unknown) {
  if (status !== 200 && status !== 500) return null
  return typeof data === 'object' &&
    data !== null &&
    'ok' in data &&
    typeof data.ok === 'boolean' &&
    'unbalanced_journals' in data
    ? (data as Conservation)
    : null
}

export const financeApi = {
  listBillingAccounts: (query: PageQuery) =>
    http.get<OffsetPage<BillingAccount>>('/billing-accounts', query),
  updateBillingAccount: (id: string, body: Partial<BillingAccountInput>) =>
    http.patch<BillingAccount>(`/billing-accounts/${segment(id)}`, body),
  getWallet: (id: string) => http.get<Wallet>(`${accountPath(id)}/wallet`),
  topUp: (id: string, body: CreditInput) =>
    http.post<JsonObject>(`${accountPath(id)}/topups`, body),
  grant: (id: string, body: GrantInput) =>
    http.post<JsonObject>(`${accountPath(id)}/grants`, body),
  adjustWallet: (
    id: string,
    body: DeltaInput & { lot_kind?: 'CASH' | 'GRANT'; force_debt?: boolean }
  ) => http.post<JsonObject>(`${accountPath(id)}/adjustments`, body),
  freezeWallet: (id: string, body: { frozen: boolean; reason: string }) =>
    http.post<JsonObject>(`${accountPath(id)}/freeze`, body),
  setCreditPolicy: (
    id: string,
    body: {
      expected_version: string
      credit_limit_decimal: string
      policy: WalletPolicy
    }
  ) => http.post<JsonObject>(`${accountPath(id)}/credit-policy`, body),
  getDefaultCreditPolicy: () =>
    http.get<DefaultCreditPolicy>('/finance/credit-policy/default'),
  saveDefaultCreditPolicy: (body: {
    default_credit_limit_decimal: string
    default_wallet_policy: WalletPolicy
  }) => http.put<DefaultCreditPolicy>('/finance/credit-policy/default', body),
  batchCreditPolicy: (body: CreditBatchInput) =>
    http.post<CreditBatchResult>('/finance/credit-policy/batch', body),
  refundCharge: (
    id: string,
    body: { external_ref: string; amount_decimal: string; reason: string }
  ) => http.post<JsonObject>(`/finance/charges/${segment(id)}/refunds`, body),
  adjustCharge: (id: string, body: DeltaInput) =>
    http.post<JsonObject>(`/finance/charges/${segment(id)}/adjustments`, body),
  listCharges: (query: PageQuery & Filters) =>
    http.get<OffsetPage<Charge>>('/finance/charges', query),
  listTransactions: (query: PageQuery & Filters) =>
    http.get<OffsetPage<Transaction>>('/finance/transactions', query),
  listLedgerEntries: (query: PageQuery & Filters) =>
    http.get<OffsetPage<LedgerEntry>>('/finance/ledger-entries', query),
  getRequest: (id: string) => http.get<RequestBilling>(requestPath(id)),
  getSummary: (query: Filters) =>
    http.get<FinanceSummary>('/finance/summary', query),
  listHolds: (query: PageQuery & Filters) =>
    http.get<OffsetPage<Hold>>('/finance/holds', query),
  resolveRequest: (id: string, body: ResolveRequestInput) =>
    http.post<JsonObject>(`${requestPath(id)}/resolve`, body),
  resolveAttempt: (id: string, attemptId: string, body: ResolveAttemptInput) =>
    http.post<{ replayed: boolean; state: string }>(
      `${requestPath(id)}/attempts/${segment(attemptId)}/resolve`,
      body
    ),
  listAsyncTasks: (query: PageQuery & Filters) =>
    http.get<OffsetPage<AsyncTask>>('/finance/async-tasks', query),
  saveReconciliationBudget: (
    currency: string,
    body: { limit_decimal: string }
  ) =>
    http.put<{ limit_atoms: string; used_atoms: string }>(
      `/finance/reconciliation/budgets/${segment(currency)}`,
      body
    ),
  saveReconciliationPolicy: (body: ReconciliationPolicyInput) =>
    http.put<{ limit_atoms: string; used_atoms: string }>(
      '/finance/reconciliation/policies',
      body
    ),
  listReconciliationCases: (query: { limit: number; min_age_days: number }) =>
    http.get<{ data: ReconciliationCase[] }>(
      '/finance/reconciliation/cases',
      query
    ),
  getConservation: async () => {
    try {
      const data = await http.get<Conservation>('/finance/conservation')
      return data
    } catch (error) {
      const response = error instanceof AxiosError ? error.response : undefined
      const audit = readConservation(response?.status, response?.data)
      if (audit) return audit
      throw error
    }
  },
  listOverruns: (query: PageQuery & Filters) =>
    http.get<OffsetPage<EnterpriseOverrun>>(
      '/finance/enterprise-overruns',
      query
    ),
}
