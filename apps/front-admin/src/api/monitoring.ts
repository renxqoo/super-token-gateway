import { http } from './client'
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

export const monitoringApi = {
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
  listAuditLogs: (query: PageQuery) =>
    http.get<OffsetPage<AuditLog>>('/audit-logs', query),
}
