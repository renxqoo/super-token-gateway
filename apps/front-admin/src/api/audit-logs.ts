import { http } from './client'
import { type JsonObject, type KeysetCursor } from './shared'

export type AdminAuditLog = {
  id: string
  actor_user_id: string | null
  actor_email?: string | null
  actor_name?: string | null
  actor_role?: 'USER' | 'SUPER_ADMIN' | null
  organization_id?: string | null
  organization_name?: string | null
  organization_slug?: string | null
  action: string
  target_type: string
  target_id: string
  payload: JsonObject
  ip: string | null
  created_at: string
}

export const auditLogsApi = {
  listAuditLogs: (query?: {
    limit?: number
    action?: string
    target_type?: string
    actor_user_id?: string
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{ items: AdminAuditLog[]; next_cursor: KeysetCursor | null }>(
      '/audit-logs',
      query
    ),
}
