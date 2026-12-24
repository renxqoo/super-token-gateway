import { http } from './client'
import { segment, type JsonObject, type KeysetCursor } from './shared'

export type RequestLogAttempt = {
  channel_id: string
  channel_key_hint?: string | null
  upstream_model: string
  status: number
  latency_ms: number
  ttft_ms?: number | null
  retry_kind?: string | null
  error_code?: string | null
}

export type AdminRequestLog = {
  request_id: string
  started_at: string
  charge_id: string | null
  organization_id: string | null
  organization_name: string | null
  api_key_id: string | null
  api_key_name?: string | null
  api_key_prefix?: string | null
  operation: string
  model_public_id: string
  channel_id: string | null
  channel_name: string | null
  http_status: number
  duration_ms: number
  ttft_ms: number | null
  error_code: string | null
  error_message: string | null
  response_id: string | null
  app_referer: string | null
  app_title: string | null
  tags: string[]
  attempts: RequestLogAttempt[]
}

export type RequestLogsCursor = {
  before_started_at: string
  before_id: string
  before_request_id: string
}

export type UsageChargeStatus = 'SETTLED' | 'ERROR'

export type AdminUsageCharge = {
  id: string
  request_id: string
  created_at: string
  organization_id: string
  organization_name: string | null
  api_key_id: string | null
  model_id: string
  model_public_id: string | null
  channel_id: string | null
  channel_name: string | null
  channel_key_id: string | null
  operation: string
  status: UsageChargeStatus
  input_tokens: string
  output_tokens: string
  cache_read_tokens: string
  cache_write_5m_tokens: string
  cache_write_1h_tokens: string
  reasoning_tokens: string
  media_units: string
  customer_currency: string
  customer_cost_atoms: string
  sub_deducted_atoms: string
  grant_deducted_atoms: string
  cash_deducted_atoms: string
  refunded_atoms: string
  supplier_currency: string
  supplier_cost_atoms: string
  supplier_cost_usd_atoms: string
  subsidy_atoms: string
  fx_rate_snapshot: string | null
  pricing_snapshot: JsonObject | null
  member_user_id: string | null
  response_id: string | null
  latency_ms: number
  ttft_ms: number | null
  error_code: string | null
}

export type AdminRequestLogDetailResponse = {
  request_log: AdminRequestLog
  charge: AdminUsageCharge | null
}

export type AsyncTaskOperation = 'videos' | 'batches'
export type AsyncTaskStatus =
  'QUEUED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'
export type AsyncTaskRefundEligibility =
  | 'PENDING'
  | 'AUTO_REFUNDED'
  | 'DENIED_USER_CANCELLED'
  | 'DENIED_POLICY_OR_CLIENT'
  | 'DENIED_UPSTREAM_BILLED'
  | 'DENIED_ABUSE_LIMIT'
  | 'MANUAL_REVIEW'
  | 'NOT_APPLICABLE'

export type AdminAsyncTask = {
  id: string
  public_id: string
  request_id: string
  charge_id: string | null
  organization_id: string
  organization_name: string | null
  api_key_id: string | null
  channel_id: string | null
  channel_key_id: string | null
  model_public_id: string
  operation: AsyncTaskOperation
  upstream_task_id: string | null
  status: AsyncTaskStatus
  user_cancelled: boolean
  upstream_billed: boolean
  failure_category: string | null
  refund_eligibility: AsyncTaskRefundEligibility
  refund_tx_id: string | null
  result_json: JsonObject | null
  charge_currency: string | null
  charge_cost_atoms: string | null
  charge_refunded_atoms: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export type ResolveAsyncTaskInput = {
  action: 'REFUND' | 'DENY' | 'APPROVE_REFUND' | 'DENY_REFUND'
  reason: string
}

export type ResolveAsyncTaskResult = {
  task: AdminAsyncTask
  action: 'REFUND' | 'DENY'
  refunded: boolean
  refunded_atoms: string
  transaction_id: string | null
  cash_refund_atoms?: string
  grant_refund_atoms?: string
}

export type ApiKeySpendWindow = 'DAILY' | 'MONTHLY' | 'LIFETIME'

export type AdminApiKey = {
  id: string
  organization_id: string
  organization_name: string | null
  organization_slug: string | null
  organization_currency?: string | null
  organization_kind?: 'PERSONAL' | 'TEAM' | null
  organization_is_internal?: boolean
  created_by_user_id: string | null
  member_user_id: string | null
  name: string
  key_prefix: string
  allowed_models: string[] | null
  allowed_ip_cidrs?: string[]
  tags: string[]
  rpm_limit: number | null
  tpm_limit: number | null
  max_concurrency: number | null
  spend_limit_atoms: string | null
  spend_limit_window: ApiKeySpendWindow | null
  current_spend_atoms?: string
  total_spend_atoms?: string
  current_spend_window_key?: string | null
  enabled: boolean
  disabled_by_admin?: boolean
  revoked_at?: string | null
  expires_at: string | null
  last_used_at: string | null
  created_at: string
}

export type AdminUpdateApiKeyInput = {
  name?: string
  enabled?: boolean
  allowed_models?: string[] | null
  allowed_ip_cidrs?: string[]
  rpm_limit?: number | null
  tpm_limit?: number | null
  max_concurrency?: number | null
  spend_limit_atoms?: string | null
  spend_limit_window?: ApiKeySpendWindow | null
  expires_at?: string | null
  tags?: string[]
}

export type UsageMonitorRuleCode =
  | 'SPEND_SPIKE'
  | 'ERROR_BURST'
  | 'HIGH_REJECT_RATE'
  | 'KEY_ABUSE'
  | 'IP_BLOCK_BURST'
export type UsageMonitorSeverity = 'INFO' | 'WARN' | 'CRITICAL'
export type UsageMonitorStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED'

export type AdminUsageMonitorFinding = {
  id: string
  organization_id: string
  organization_name?: string | null
  organization_slug?: string | null
  organization_currency?: string | null
  organization_is_internal?: boolean
  api_key_id: string | null
  api_key_name?: string | null
  api_key_prefix?: string | null
  rule_code: UsageMonitorRuleCode
  severity: UsageMonitorSeverity
  status: UsageMonitorStatus
  window_start: string
  window_end: string
  metrics: JsonObject
  resolved_by_user_id: string | null
  resolved_at: string | null
  created_at: string
}

export type UsageMonitorReplayInput = {
  now_ms?: number
  lookback_minutes?: number
  error_burst_threshold?: number
  spend_spike_multiplier?: number
  spend_spike_min_atoms?: string
  high_reject_rate_bps?: number
  high_reject_min_requests?: number
  ip_block_burst_threshold?: number
}

export type UsageMonitorReplayResult = {
  summary: {
    window_start: string
    window_end: string
    windows_evaluated?: number
    findings_created: number
    error_burst_findings: number
    spend_spike_findings: number
    high_reject_rate_findings: number
    ip_block_burst_findings?: number
  }
}

export const observabilityApi = {
  listRequestLogs: (query?: {
    organization_id?: string
    api_key_id?: string
    model_public_id?: string
    channel_id?: string
    operation?: string
    http_status?: number
    error_code?: string
    request_id?: string
    response_id?: string
    from?: string
    to?: string
    limit?: number
    before_started_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminRequestLog[]
      next_cursor: RequestLogsCursor | null
    }>('/request-logs', query),
  getRequestLog: (requestId: string) =>
    http.get<AdminRequestLogDetailResponse>(
      `/request-logs/${segment(requestId)}`
    ),
  listCharges: (query?: {
    organization_id?: string
    api_key_id?: string
    model_id?: string
    channel_id?: string
    status?: UsageChargeStatus
    from?: string
    to?: string
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminUsageCharge[]
      next_cursor: KeysetCursor | null
    }>('/charges', query),
  exportChargesCsv: (query: {
    from: string
    to: string
    organization_id?: string
    model_id?: string
    channel_id?: string
    status?: UsageChargeStatus
    max_rows?: number
  }) =>
    http.get<string>('/charges/export.csv', query, {
      responseType: 'text',
    }),
  listAsyncTasks: (query?: {
    organization_id?: string
    status?: AsyncTaskStatus
    operation?: AsyncTaskOperation
    refund_eligibility?: AsyncTaskRefundEligibility
    model_public_id?: string
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminAsyncTask[]
      next_cursor: KeysetCursor | null
    }>('/async-tasks', query),
  resolveAsyncTask: (taskId: string, body: ResolveAsyncTaskInput) =>
    http.post<ResolveAsyncTaskResult>(
      `/async-tasks/${segment(taskId)}/resolve`,
      body
    ),
  listApiKeys: (query?: {
    organization_id?: string
    include_internal?: 'true' | 'false'
    q?: string
    enabled?: 'true' | 'false'
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminApiKey[]
      next_cursor?: KeysetCursor | null
      total?: number
    }>('/api-keys', query),
  updateApiKey: (keyId: string, body: AdminUpdateApiKeyInput) =>
    http.patch<{ api_key: AdminApiKey }>(`/api-keys/${segment(keyId)}`, body),
  revokeApiKey: (keyId: string) =>
    http.delete<{ revoked: boolean; api_key: AdminApiKey }>(
      `/api-keys/${segment(keyId)}`
    ),
  listUsageMonitorFindings: (query?: {
    organization_id?: string
    status?: UsageMonitorStatus
    rule_code?: UsageMonitorRuleCode
    severity?: UsageMonitorSeverity
    include_internal?: 'true' | 'false'
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminUsageMonitorFinding[]
      next_cursor?: KeysetCursor | null
      total?: number
    }>('/usage-monitor/findings', query),
  updateUsageMonitorFinding: (
    findingId: string,
    body: { status: 'ACKNOWLEDGED' | 'RESOLVED' }
  ) =>
    http.patch<{ finding: AdminUsageMonitorFinding }>(
      `/usage-monitor/findings/${segment(findingId)}`,
      body
    ),
  replayUsageMonitor: (body?: UsageMonitorReplayInput) =>
    http.post<UsageMonitorReplayResult>(
      '/usage-monitor/replay',
      body && typeof body === 'object' ? body : {}
    ),
}
