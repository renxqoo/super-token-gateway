import { type SettlementCurrency } from '@gateway/kernel'
import { type CreatedCursor } from './billing'
import { http } from './client'
import { type MarketplaceDisplayRates } from './marketplace'
import { safeQuery, segment } from './shared'

export type ModelEndpointItem = {
  name: string
  provider_name: string
  tag: string
  operations: string[]
  context_window: number
  max_output_tokens: number
  zdr: boolean
  data_collection: 'allow' | 'deny'
  region: string | null
  latency_ms: number | null
  ttft_ms: number | null
  pricing: MarketplaceDisplayRates | null
}

export type ModelEndpointsResponse = {
  model_id: string
  public_id: string
  display_name: string
  display_currency: string
  endpoints: ModelEndpointItem[]
}

export type ClientRequestLogAttempt = {
  attempt: number
  status: number
  latency_ms: number
  ttft_ms: number | null
  retry_kind: string | null
  error_code: string | null
}

export type ClientRequestLog = {
  request_id: string
  started_at: string
  charge_id: string | null
  organization_id: string
  api_key_id: string | null
  operation: string
  model_public_id: string
  http_status: number
  duration_ms: number
  ttft_ms: number | null
  error_code: string | null
  error_message: string | null
  response_id: string | null
  app_referer: string | null
  app_title: string | null
  tags: string[]
  attempts: ClientRequestLogAttempt[]
}

export type RequestLogCursor = {
  before_started_at: string
  before_id: string
  before_request_id: string
}

export type RequestLogsQuery = {
  api_key_id?: string
  model?: string
  model_public_id?: string
  operation?: string
  status?: number
  http_status?: number
  error_code?: string
  request_id?: string
  from?: string
  to?: string
  limit?: number
  before_started_at?: string
  before_id?: string
  before_request_id?: string
}

export type RequestLogChargeSummary = {
  id: string
  request_id: string
  created_at: string
  model_id: string
  operation: string
  status: string
  input_tokens: string
  output_tokens: string
  cache_read_tokens: string
  reasoning_tokens: string
  media_units: string
  customer_currency: SettlementCurrency
  customer_cost_atoms: string
  refunded_atoms: string
  latency_ms: number
  ttft_ms: number | null
  error_code: string | null
}

export type ClientRequestLogDetail = {
  request_log: ClientRequestLog
  charge: RequestLogChargeSummary | null
}

export type AsyncTaskOperation = 'videos' | 'batches'
export type AsyncTaskStatus =
  'QUEUED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'
export type AsyncTaskFailureCategory =
  | 'UPSTREAM_SYSTEM'
  | 'TIMEOUT'
  | 'USER_CANCELLED'
  | 'CONTENT_POLICY'
  | 'INVALID_INPUT'
  | 'UPSTREAM_BILLED'
  | 'UNKNOWN'
export type AsyncTaskRefundEligibility =
  | 'PENDING'
  | 'AUTO_REFUNDED'
  | 'DENIED_USER_CANCELLED'
  | 'DENIED_POLICY_OR_CLIENT'
  | 'DENIED_UPSTREAM_BILLED'
  | 'DENIED_ABUSE_LIMIT'
  | 'MANUAL_REVIEW'
  | 'NOT_APPLICABLE'

export type ClientAsyncTask = {
  id: string
  public_id?: string
  request_id: string
  charge_id: string | null
  organization_id: string
  api_key_id: string | null
  model_public_id: string
  operation: AsyncTaskOperation
  status: AsyncTaskStatus
  user_cancelled: boolean
  failure_category: AsyncTaskFailureCategory | null
  refund_eligibility: AsyncTaskRefundEligibility
  refund_tx_id: string | null
  result_json: Record<string, unknown> | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export type AsyncTasksQuery = {
  status?: AsyncTaskStatus
  operation?: AsyncTaskOperation
  model_public_id?: string
  limit?: number
  before_created_at?: string
  before_id?: string
}

const orgBase = (orgId: string) => `/orgs/${segment(orgId)}`

export const observabilityApi = {
  getModelEndpoints: (publicId: string, query?: { currency?: string }) =>
    http.get<ModelEndpointsResponse>(
      `/models/${segment(publicId)}/endpoints`,
      safeQuery(query)
    ),
  listRequestLogs: (orgId: string, query?: RequestLogsQuery) =>
    http.get<{
      items: ClientRequestLog[]
      next_cursor: RequestLogCursor | null
    }>(`${orgBase(orgId)}/request-logs`, safeQuery(query)),
  getRequestLog: (orgId: string, requestId: string) =>
    http.get<ClientRequestLogDetail>(
      `${orgBase(orgId)}/request-logs/${segment(requestId)}`
    ),
  listAsyncTasks: (orgId: string, query?: AsyncTasksQuery) =>
    http.get<{
      items: ClientAsyncTask[]
      next_cursor: CreatedCursor | null
    }>(`${orgBase(orgId)}/async-tasks`, safeQuery(query)),
  cancelAsyncTask: (orgId: string, taskId: string) =>
    http.post<{ task: ClientAsyncTask }>(
      `${orgBase(orgId)}/async-tasks/${segment(taskId)}/cancel`,
      {}
    ),
}
