import { http } from './client'
import { type RequestDiagnosticSummary } from './finance'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'

type FindingDisposition = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED'

export type UsageFinding = {
  id: string
  policy_version: string
  window_start: string
  rule_key: string
  channel_id: string
  model: string
  operation: string
  currency: string
  evidence: JsonObject
  matched: boolean
  disposition: FindingDisposition
  revision: number
  created_at: string
  observed_at: string
}

export type FindingCursor = { before_window: string; before_id: string }

export type PendingSyncEntityType =
  | 'organization'
  | 'billing_account'
  | 'upstream_account'
  | 'channel'
  | 'model'
  | 'route'
  | 'pricing_template'
  | 'pricing_override'
  | 'api_key'
  | 'credit_policy'

export type PendingSyncItem = {
  entity_type: PendingSyncEntityType
  entity_id: string
  name: string
  sync_status: 'PENDING' | 'FAILED' | 'CONFLICT'
  last_sync_error: string | null
  updated_at: string
}

export type PendingSyncResponse = {
  items: PendingSyncItem[]
  total: number
  failed_count: number
  pending_count: number
}

export type AuditLog = {
  id: string
  actorUserId: string | null
  actorEmail: string | null
  orgId: string | null
  action: string
  targetType: string
  targetId: string | null
  metadata: JsonObject | null
  createdAt: string
}

export type RequestLogAttempt = {
  id: string
  channel_id?: string | null
  channel: string
  status: number | null
  error_code: string | null
  error_message: string | null
  failure_kind?: string | null
}

export type RequestLog = {
  request_id: string
  client_ip: string | null
  billing_request_id: string | null
  billing_link_id?: string | null
  billing_account_id: string | null
  api_key_id: string | null
  api_key_name: string | null
  request_user: {
    id: string
    display_name: string | null
    email: string | null
    source: 'enterprise_member' | 'personal_key'
  } | null
  started_at: string
  duration_ms: number
  operation: string
  model: string | null
  channel_id?: string | null
  channel: string | null
  status: number | null
  error_code: string | null
  error_message: string | null
  failure_kind?: string | null
  attempts: RequestLogAttempt[]
  diagnostics?: RequestDiagnosticSummary | null
}

export type RequestLogCursor = {
  before_started_at: string
  before_request_id: string
}

export const monitoringApi = {
  listRequestLogs: (
    query: {
      limit: number
      request_id?: string
      user_id?: string
      model?: string
      channel?: string
      channel_id?: string
      failure_kind?: string
      failed_channel_id?: string
      outcome?: string
    } & Partial<RequestLogCursor>
  ) =>
    http.get<{ items: RequestLog[]; next_cursor: RequestLogCursor | null }>(
      '/request-logs',
      query
    ),
  listFindings: (
    query: { limit: number; disposition?: string; channel_id?: string } & (
      FindingCursor | Record<never, never>
    )
  ) =>
    http.get<{ data: UsageFinding[]; next_cursor: FindingCursor | null }>(
      '/usage-monitor/findings',
      query
    ),
  updateFinding: (
    id: string,
    body: {
      revision: number
      disposition: 'ACKNOWLEDGED' | 'RESOLVED'
      reason: string
    }
  ) =>
    http.patch<Pick<UsageFinding, 'id' | 'disposition' | 'revision'>>(
      `/usage-monitor/findings/${segment(id)}`,
      body
    ),
  replay: (body: { policy_version: string; from: string; to: string }) =>
    http.post<{ scheduled: number }>('/usage-monitor/replay', body),
  listAuditLogs: (
    query: PageQuery & {
      actor?: string
      action?: string
      target_type?: string
      target_id?: string
      from?: string
      to?: string
    }
  ) => http.get<OffsetPage<AuditLog>>('/audit-logs', query),
  getPendingSync: (query?: {
    entity_type?: string
    sync_status?: string
    limit?: number
    offset?: number
  }) => http.get<PendingSyncResponse>('/sync/pending', query),
}
