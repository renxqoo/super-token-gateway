import { AxiosError } from 'axios'
import type {
  AdminTransfer,
  TransferOrder,
  TransferBalance,
} from '@gateway/contracts/wallet-transfers'
import type {
  PublishedRequestReservationPolicy,
  RequestReservationPolicy,
  ReservationQuote,
  SnapshotReservationQuote,
} from '@gateway/kernel'
import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject, type SyncedRow } from './shared'

export type WalletPolicy = 'GIFT_FIRST' | 'CASH_FIRST' | 'EARLIEST_EXPIRY'
export type WalletPolicyMode = 'INHERIT' | 'CUSTOM'
export type CreditDefaultDebtPolicy =
  'APPLY_AND_FREEZE' | 'PIN_INDEBTED_AS_CUSTOM'
export type CreditSyncStatus = 'SYNCED' | 'PENDING' | 'CONFLICT' | 'FAILED'
export type CreditReconcileResolution =
  'ADOPT_GATEWAY_AS_CUSTOM' | 'FORCE_INHERIT_DEFAULT'

export type RequestReservationPolicyUpdate = RequestReservationPolicy & {
  expected_revision: number
  reason: string
  dry_run: boolean
}

export type RequestReservationPolicyPreview = {
  policy: PublishedRequestReservationPolicy
  billing_account_count: number
  scopes: Array<{
    id: string
    billing_account_count: number
    route_count: number
    channel_count: number
  }>
}

type BillingAccountWalletSummary = {
  available_atoms: string
  reserved_atoms: string
  spent_atoms: string
  debt_atoms: string
  credit_limit_atoms: string
  manual_frozen: boolean
  evidence_disputed: boolean
  freeze_reason: string | null
}

export type BillingAccount = SyncedRow & {
  id: string
  orgId: string
  org_name?: string
  org_kind?: 'PERSONAL' | 'ENTERPRISE'
  active_key_count?: number
  wallet?: BillingAccountWalletSummary | null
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
  adjusted_atoms: string
}

export type Wallet = {
  billing_account_id: string
  gateway_billing_account_id?: string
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
  enterprise_managed?: boolean
  assignable_atoms?: string
  assignable_decimal?: string
  member_available_atoms?: string
  member_available_decimal?: string
  member_reserved_atoms?: string
  member_reserved_decimal?: string
  member_spent_atoms?: string
  member_spent_decimal?: string
  enterprise_total_available_atoms?: string
  enterprise_total_available_decimal?: string
  credit_limit_mode?: WalletPolicyMode
  wallet_policy_mode?: WalletPolicyMode
  platform_default_credit_limit_atoms?: string
  platform_default_credit_limit_decimal?: string
  platform_default_wallet_policy?: WalletPolicy
  credit_sync_status?: CreditSyncStatus
  credit_sync_error?: string | null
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

export type PlatformCreditDefault = {
  currency: string
  default_credit_limit_atoms: string
  default_credit_limit_decimal: string
  default_wallet_policy: WalletPolicy
  debt_policy: CreditDefaultDebtPolicy
  revision: number
  inherit_account_count: number
  custom_account_count: number
  enterprise_account_count: number
  pending_sync_count: number
  conflict_count: number
  updated_by: string | null
  updated_at: string | null
}

export type PlatformCreditDefaultsResponse = {
  scale: number
  items: PlatformCreditDefault[]
}

export type DefaultCreditPolicyUpdateInput = {
  default_credit_limit_decimal?: string
  default_wallet_policy?: WalletPolicy
  expected_revision?: number
  dry_run: boolean
  debt_policy?: CreditDefaultDebtPolicy
  pin_billing_account_ids?: string[]
  reason?: string
}

export type DefaultCreditPolicyPreviewItem = {
  billing_account_id: string
  org_id: string
  name: string
  currency: string
  credit_limit_mode?: WalletPolicyMode
  wallet_policy_mode?: WalletPolicyMode
  current_credit_limit_atoms?: string
  next_credit_limit_atoms?: string
  credit_limit_atoms?: string
  current_debt_atoms?: string
  debt_atoms?: string
  current_policy?: WalletPolicy
  next_policy?: WalletPolicy
  will_freeze?: boolean
  pinned_credit_limit_atoms?: string
  pin_eligible?: boolean
  will_freeze_if_pinned?: boolean
  freeze_reason?: string | null
  ok?: boolean
  action: string
  error?: string
}

export type DefaultCreditPolicyResult = {
  is_lowering?: boolean
  dry_run: boolean
  currency: string
  default_credit_limit_atoms: string
  default_credit_limit_decimal: string
  default_wallet_policy: WalletPolicy
  debt_policy: CreditDefaultDebtPolicy
  revision: number
  matched_inherit_count?: number
  skipped_custom_count?: number
  skipped_enterprise_count?: number
  will_adopt_custom_count?: number
  pin_eligible_count?: number
  will_freeze_count?: number
  synced_count?: number
  updated_count?: number
  adopted_custom_count?: number
  pinned_custom_count?: number
  conflict_count: number
  failed_count: number
  pending_count?: number
  truncated?: boolean
  items: DefaultCreditPolicyPreviewItem[]
}

export type CreditBatchInput = {
  scope: 'ALL_BILLING_ACCOUNTS' | 'ORGANIZATION' | 'USER' | 'BILLING_ACCOUNTS'
  mode?: WalletPolicyMode
  currency?: string
  only_inherited?: boolean
  org_id?: string
  user_id?: string
  billing_account_ids?: string[]
  only_default_billing_account?: boolean
  credit_limit_decimal?: string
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
  skipped?: boolean
  skipped_reason?: string
  credit_limit_mode?: WalletPolicyMode
  wallet_policy_mode?: WalletPolicyMode
  error?: string
  current_credit_limit_atoms?: string
  next_credit_limit_atoms?: string
  current_debt_atoms?: string
  current_policy?: WalletPolicy
  next_policy?: WalletPolicy
  will_freeze?: boolean
  credit_limit_atoms?: string
  debt_atoms?: string
  freeze_reason?: string | null
}

export type CreditBatchResult = {
  dry_run: boolean
  scope: CreditBatchInput['scope']
  mode?: WalletPolicyMode
  matched_count: number
  updated_count: number
  skipped_count?: number
  failed_count: number
  items: CreditBatchItem[]
}

export type AdminEnterpriseAllocation = {
  id: string
  member_id: string
  member_display_name?: string | null
  member_email?: string | null
  member_role?: string | null
  amount_atoms: string
  available_atoms: string
  reserved_atoms: string
  spent_atoms: string
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED'
  expires_at: string | null
  created_at: string
  reason: string
}

type SettlementBasis =
  | 'observed'
  | 'estimated'
  | 'observed_partial'
  | 'request_completion'
  | 'input_characters'
  | 'receipt'
  | 'manual'
  | 'unrecorded'

export type ChargeSettlementBasis = {
  customer: SettlementBasis
  supplier: SettlementBasis
  estimated_dimensions: ('input_tokens' | 'output_tokens')[] | null
}

export type Charge = {
  id: string
  request_id: string
  billing_account_id: string
  billing_account_name?: string | null
  org_name?: string | null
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
  settlement_basis?: ChargeSettlementBasis | null
  customer_atoms: string
  funded_atoms: string
  debt_atoms: string
  refunded_atoms: string
  net_revenue_atoms: string
  supplier_cost_atoms: string
  booked_supplier_cost_atoms?: string
  converted_supplier_cost_atoms?: string | null
  converted_supplier_cost_decimal?: string | null
  converted_gross_margin_atoms?: string | null
  converted_gross_margin_decimal?: string | null
  conversion_currency?: string | null
  gross_margin_atoms: string | null
  outcome: string
  created_at: string
}

export type Transaction = {
  id: string
  side: 'CUSTOMER' | 'SUPPLIER'
  entity_id: string
  billing_account_id: string | null
  billing_account_name?: string | null
  org_name?: string | null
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
  usage_authorization?: { conversation_v1?: unknown }
  attempt_id: string
  account_id: string
  account_name?: string | null
  channel_id: string
  channel_name?: string | null
  currency: string
  held_atoms: string
  state: string
  cost_version_id?: string
  customer_price_version_id?: string
  customer_pricing_snapshot?: { rate_card_id?: string } | null
  provider_request_id?: string
  resolution?: { supplier_cost_atoms?: string }
  overrun?: {
    state: 'PENDING' | 'REVIEWED'
    supplier_cost_atoms: string
    excess_atoms: string
    confirmed_cost_atoms?: string
    evidence_ref?: string
  }
}

type DeliveryReview = {
  reason: 'NO_OUTPUT' | 'UNCONFIRMED'
  usage?: Record<string, string>
  report?: { actor: string; reason: string; reported_at: string }
  decision?: 'RELEASE' | 'SETTLE' | 'CONFIRM_CHARGE' | 'REFUND_REMAINDER'
  actor?: string
  explanation?: string
  reviewed_at?: string
}

export type Hold = {
  meteringSequence?: number
  customerDeadlineAt?: string | null
  deliveryConfirmationDueAt?: string | null
  customerOverrunAtoms?: string | null
  deliveryWrite?: {
    write_result: 'pending' | 'completed' | 'failed' | 'unconfirmed'
    missing_dimensions?: string[]
  } | null
  deliveryReview?: DeliveryReview | null
  currency: string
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
  reconciliationReason?: string | null
}

type FinishReason = { index?: number; reason: string; category?: string }

export type RequestDiagnosticSummary = {
  status?: number | null
  outcome?: 'succeeded' | 'truncated' | 'failed' | 'cancelled'
  client_http_status?: number | null
  client_transport?: 'http' | 'sse'
  gateway_http?: { method: string; path: string; client: string | null }
  client_parameters?: Record<string, boolean | number | string>
  terminal_error_code?: string
  video_task?: {
    action: 'poll' | 'cancel' | 'list'
    task_id?: string
    submission_request_id?: string
    status?: string
    poll?: {
      id: string
      channel_id: string
      provider_plugin_id?: string
      provider_name?: string
      provider_version?: string
      dispatch: 'not_sent' | 'uncertain' | 'sent'
      upstream_status?: number
      upstream_request_id?: string
      observed_task_status?: string
      response_body_complete?: true
      upstream_business_code?: string
      provider_error?: RequestAttemptDiagnostic['provider_error']
    }
  }
  error_code?: string | null
  error_message?: string | null
}

export type AttemptReservationQuote =
  ReservationQuote | SnapshotReservationQuote

export type RequestAttemptDiagnostic = {
  attempt_id: string
  order: number
  channel: string
  route_id?: string
  upstream_model?: string
  provider_name?: string
  provider_version?: string
  provider_plugin_id?: string
  upstream_status?: number
  dispatch?: 'not_sent' | 'uncertain' | 'sent'
  upstream_request_id?: string
  upstream_response_id?: string
  adapted_response_id?: string
  adapted_response_status?: string
  adapted_terminal_event?: string
  upstream_response_status?: string
  upstream_business_code?: string
  terminal_event?: string
  upstream_protocol_complete?: boolean
  response_body_complete?: boolean
  finish_reasons?: FinishReason[]
  adapted_finish_reasons?: FinishReason[]
  provider_error?: {
    code?: string
    type?: string
    summary?: string
    source: string
    retry_kind?: 'client_error' | 'rate_limit' | 'auth_error' | 'retryable'
    rule_index?: number
    rule_digest?: string
  }
  adapted_provider_error?: { code?: string; type?: string; source: string }
  gateway_error?: { code: string; stage: string; message?: string }
  legacy_error?: { code: string; message?: string }
  billing_usage?: {
    status: string
    source?: string
    estimated_dimensions?: string[]
    missing_dimensions?: string[]
  }
  settlement_estimate?: Partial<
    Record<
      'input_tokens' | 'output_tokens',
      {
        method: 'tokenizer' | 'prepared_text' | 'request_body' | 'plaintext'
        initial: number
        limited: number
        fitted: string
      }
    >
  >
  usage_outside_authorization?: {
    usage: Record<string, string>
    source: 'observed' | 'estimated'
  }
  requested_output_tokens?: string
  sent_output_tokens?: string
  reserved_output_tokens?: number
  reservation_policy?: {
    revision: number
    mode: 'REGULAR' | 'STRICT'
    rule_ids: string[]
    rule_names: string[]
    clamp_reasons: Array<
      'CUSTOMER' | 'SUPPLIER' | 'CONTEXT' | 'SUPPLIER_RESERVE_LIMIT'
    >
    customer_quote?: AttemptReservationQuote
    supplier_quote?: AttemptReservationQuote
  }
  input_reservation?: {
    visible_tokens: number
    context_length?: number
    context_input_tokens?: number
    context_output_tokens?: number
    tokenizer_input_tokens?: number
    tokenizer_bound?:
      | {
          tokens: number
          proof_id: string
          max_extra_tokens: number
          plugin_id: string
          model_revision: string
          template_sha256: string
        }
      | {
          fallback:
            | 'profile_mismatch'
            | 'unsupported_request'
            | 'count_unavailable'
            | 'bound_exceeded'
            | 'check_unavailable'
            | 'revision_unavailable'
        }
    provider_input_tokens?: number
    media_estimate_tokens: number
    wire_text_estimate_tokens?: number
    customer_price_ceiling?: string
    supplier_price_ceiling?: string
  }
  output_limit_source?: string
  response_body_limit?: {
    limit_bytes: number
    observed_bytes_at_least?: number
    declared_bytes?: number
  }
  reconciliation_reason?: string
}

export type RequestDiagnostics = {
  request: RequestDiagnosticSummary | null
  attempts: RequestAttemptDiagnostic[]
}

type RequestBilling = {
  metering_decisions?: {
    sequence: number
    recorded_at: string
    decision: Record<string, unknown>
  }[]
  hold: Hold | null
  charge: Charge | null
  entries: LedgerEntry[]
  diagnostics?: RequestDiagnostics | null
}

type ResolveRequestInput = {
  operation_id?: string
  expected_sequence?: number
  scope?: 'CUSTOMER' | 'ALL'
  evidence_ref?: string
} & (
  | {
      action: 'RELEASE' | 'OPEN_REVIEW' | 'CONFIRM_CHARGE' | 'REFUND_REMAINDER'
      reason: string
    }
  | {
      action: 'SETTLE'
      reason: string
      billing_price_id: string
      usage?: Record<string, string>
      supplier_cost_atoms: string
      supplier_cost_version_id?: string
    }
)
type ResolveAttemptInput = {
  operation_id?: string
  expected_sequence?: number
  reason: string
  evidence_ref: string
} & (
  | { action: 'RELEASE' }
  | { action: 'SETTLE'; supplier_cost_atoms: string }
  | {
      action: 'CONFIRM_OVERRUN'
      supplier_cost_atoms: string
      auto_adjust?: boolean
      allow_negative?: boolean
    }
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
  metering_sequence?: number | null
  delivery_review?: DeliveryReview | null
  overdue?: boolean
  request_id: string
  billing_account_id: string
  billing_account_name?: string | null
  org_name?: string | null
  currency?: string | null
  model: string
  operation: string
  state: string
  created_at: string
  reconciliation_started_at?: string | null
  reconciliation_reason?: string | null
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

export type ReconciliationCaseCounts = {
  total: number
  unknown: number
  overrun: number
  review: number
  released: number
}

export type ReconciliationCasesResponse = {
  data: ReconciliationCase[]
  total?: number
  limit?: number
  offset?: number
  counts?: ReconciliationCaseCounts
}

export type SupplierPeriodStatementRow = {
  account_id: string
  account_name: string | null
  account_state: string | null
  currency: string
  opening_balance_atoms: string
  period_recharge_atoms: string
  period_cost_atoms: string
  period_adjustment_net_atoms: string
  closing_balance_atoms: string
  live_balance_atoms: string
  live_reserved_atoms: string
  unknown_reserved_atoms: string
  unknown_attempt_count: number
  pending_overrun_count: number
  pending_overrun_excess_atoms: string
  reconciled: boolean
}

export type SupplierPeriodStatementTotalRow = {
  currency: string
  account_count: number
  opening_balance_atoms: string
  period_recharge_atoms: string
  period_cost_atoms: string
  period_adjustment_net_atoms: string
  closing_balance_atoms: string
  live_balance_atoms: string
  live_reserved_atoms: string
  unknown_reserved_atoms: string
  unknown_attempt_count: number
  pending_overrun_count: number
  pending_overrun_excess_atoms: string
  reconciled: boolean
}

export type SupplierPeriodStatementReport = {
  from: string | null
  to: string | null
  account_id: string | null
  currency: string | null
  items: SupplierPeriodStatementRow[]
  totals_by_currency: SupplierPeriodStatementTotalRow[]
}

export type CustomerPeriodStatementRow = {
  wallet_id: string
  billing_account_id: string
  billing_account_name?: string | null
  org_name?: string | null
  currency: string
  opening_balance_atoms: string
  opening_debt_atoms: string
  opening_net_atoms: string
  period_credit_atoms: string
  period_cash_topup_atoms: string
  period_grant_atoms: string
  period_consumed_atoms: string
  period_refunded_atoms: string
  period_expired_atoms: string
  period_transfer_net_atoms: string
  period_adjustment_net_atoms: string
  closing_balance_atoms: string
  closing_debt_atoms: string
  closing_net_atoms: string
  live_available_atoms: string
  live_reserved_atoms: string
  live_debt_atoms: string
  manual_frozen: boolean
  evidence_disputed: boolean
  reconciled: boolean
}

export type CustomerPeriodStatementTotalRow = {
  currency: string
  account_count: number
  opening_balance_atoms: string
  opening_debt_atoms: string
  opening_net_atoms: string
  period_credit_atoms: string
  period_cash_topup_atoms: string
  period_grant_atoms: string
  period_consumed_atoms: string
  period_refunded_atoms: string
  period_expired_atoms: string
  period_transfer_net_atoms: string
  period_adjustment_net_atoms: string
  closing_balance_atoms: string
  closing_debt_atoms: string
  closing_net_atoms: string
  live_available_atoms: string
  live_reserved_atoms: string
  live_debt_atoms: string
  reconciled: boolean
}

export type CustomerPeriodStatementReport = {
  from: string | null
  to: string | null
  billing_account_id: string | null
  currency: string | null
  items: CustomerPeriodStatementRow[]
  total: number
  limit: number
  offset: number
  totals_by_currency: CustomerPeriodStatementTotalRow[]
}

export type FinanceExportType =
  | 'charges'
  | 'transactions'
  | 'ledger_entries'
  | 'supplier_statement'
  | 'customer_statement'
  | 'enterprise_overruns'

export type ReconciliationBudget = {
  currency: string
  limit_atoms: string
  limit_decimal?: string
  used_atoms: string
  used_decimal?: string
}

export type ReconciliationPolicy = {
  id: string
  billing_account_id: string | null
  billing_account_name?: string | null
  channel_id: string
  channel_name?: string | null
  supplier_currency: string
  enabled: boolean
  include_historical: boolean
  eligible_since: string | null
  age_seconds: number
  max_customer_atoms: string
  max_customer_decimal?: string
  limit_atoms: string
  limit_decimal?: string
  used_atoms: string
  used_decimal?: string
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
  billing_account_name?: string | null
  org_name?: string | null
  member_id: string
  member_display_name?: string | null
  member_email?: string | null
  member_role?: string | null
  currency: string
  authorized_atoms: string
  actual_atoms: string
  overrun_atoms: string
  created_at: string
}

export type EnterpriseOverrunSummaryRow = {
  currency: string
  count: number
  total_overrun_atoms: string
  total_overrun_decimal?: string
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

export type SummaryDimension = SummaryAmounts & {
  key: string
  billing_account_name?: string | null
  org_name?: string | null
}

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
  listTransfers: (query: PageQuery & Filters) =>
    http.get<OffsetPage<AdminTransfer>>('/finance/transfers', query),
  transferBalance: (id: string) =>
    http.get<TransferBalance>(`${accountPath(id)}/transfer-balance`),
  transfer: (order: TransferOrder) =>
    http.post<{ id: string; replayed: boolean }>('/finance/transfers', order),
  listBillingAccounts: (
    query: PageQuery & {
      search?: string
      currency?: string
      enabled?: string
      frozen?: string
      has_debt?: string
      kind?: string
      owner_user_id?: string
      enterprise_managed?: string
    }
  ) =>
    http.get<
      OffsetPage<BillingAccount> & { wallet_summary_available?: boolean }
    >('/billing-accounts', query),
  updateBillingAccount: (id: string, body: Partial<BillingAccountInput>) =>
    http.patch<BillingAccount>(`/billing-accounts/${segment(id)}`, body),
  getWallet: (id: string, query?: { lot_scope?: 'all' | 'pool' | 'member' }) =>
    http.get<Wallet>(`${accountPath(id)}/wallet`, query),
  listMemberAllocations: (
    id: string,
    query: PageQuery & { search?: string; member_id?: string }
  ) =>
    http.get<
      OffsetPage<AdminEnterpriseAllocation> & {
        currency: string
        total_granted_atoms?: string
      }
    >(`${accountPath(id)}/member-allocations`, query),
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
      credit_limit_mode?: WalletPolicyMode
      credit_limit_decimal?: string
      wallet_policy_mode?: WalletPolicyMode
      policy?: WalletPolicy
    }
  ) => http.post<Wallet>(`${accountPath(id)}/credit-policy`, body),
  reconcileCreditPolicy: (
    id: string,
    body: {
      resolution: CreditReconcileResolution
      reason?: string
    }
  ) => http.post<Wallet>(`${accountPath(id)}/credit-policy/reconcile`, body),
  getDefaultCreditPolicies: () =>
    http.get<PlatformCreditDefaultsResponse>('/finance/credit-policy/defaults'),
  getRequestReservationPolicy: () =>
    http.get<PublishedRequestReservationPolicy>(
      '/finance/credit-policy/request-reservation'
    ),
  saveRequestReservationPolicy: (body: RequestReservationPolicyUpdate) =>
    http.put<RequestReservationPolicyPreview>(
      '/finance/credit-policy/request-reservation',
      body
    ),
  saveDefaultCreditPolicy: (
    currency: string,
    body: DefaultCreditPolicyUpdateInput
  ) =>
    http.put<DefaultCreditPolicyResult>(
      `/finance/credit-policy/defaults/${segment(currency)}`,
      body
    ),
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
  listReconciliationBudgets: () =>
    http.get<{ scale: number; items: ReconciliationBudget[] }>(
      '/finance/reconciliation/budgets'
    ),
  listReconciliationPolicies: () =>
    http.get<{ scale: number; items: ReconciliationPolicy[] }>(
      '/finance/reconciliation/policies'
    ),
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
  listReconciliationCases: (query: {
    limit?: number
    offset?: number
    min_age_days?: number
    filter?: string
    billing_account_id?: string
    account_id?: string
    channel_id?: string
    request_id?: string
  }) =>
    http.get<ReconciliationCasesResponse>(
      '/finance/reconciliation/cases',
      query
    ),
  getSupplierStatement: (query: {
    account_id?: string
    currency?: string
    from?: string
    to?: string
  }) =>
    http.get<SupplierPeriodStatementReport>(
      '/finance/statements/suppliers',
      query
    ),
  getCustomerStatement: (
    query: PageQuery & {
      billing_account_id?: string
      currency?: string
      from?: string
      to?: string
    }
  ) =>
    http.get<CustomerPeriodStatementReport>(
      '/finance/statements/customers',
      query
    ),
  exportCsv: (type: FinanceExportType, query?: Filters) =>
    http.getText('/finance/export', { type, ...query }),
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
    http.get<
      OffsetPage<EnterpriseOverrun> & {
        summary_by_currency?: EnterpriseOverrunSummaryRow[]
      }
    >('/finance/enterprise-overruns', query),
}
