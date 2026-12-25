import { http } from './client'
import { safeQuery, segment } from './shared'

export type AlertRuleKind = 'LOW_BALANCE' | 'DAILY_SPEND' | 'ERROR_RATE'
export type AlertDeliveryChannel = 'WEBHOOK' | 'EMAIL'
export type AlertDeliveryStatus = 'PENDING' | 'DELIVERED' | 'FAILED'

export type AlertRule = {
  id: string
  organization_id: string
  kind: AlertRuleKind
  threshold_atoms: string
  webhook_url: string | null
  notify_email: string | null
  cooldown_seconds: number
  enabled: boolean
  last_triggered_at: string | null
  created_at: string
  updated_at: string
}

export type CreateAlertRuleInput = {
  kind: AlertRuleKind
  threshold_atoms: string
  webhook_url?: string | null
  notify_email?: string | null
  cooldown_seconds?: number
  enabled?: boolean
}

export type UpdateAlertRuleInput = {
  threshold_atoms?: string
  webhook_url?: string | null
  notify_email?: string | null
  cooldown_seconds?: number
  enabled?: boolean
}

export type TestAlertRuleResponse = {
  ok: boolean
  http_status: number | null
  latency_ms: number
  error: string | null
  delivery_id: string
}

export type AlertDelivery = {
  id: string
  rule_id: string
  organization_id: string
  channel: AlertDeliveryChannel
  status: AlertDeliveryStatus
  payload: Record<string, unknown>
  attempts: number
  next_attempt_at: string
  last_http_status: number | null
  last_error: string | null
  created_at: string
  delivered_at: string | null
}

export type AlertDeliveriesQuery = {
  rule_id?: string
  status?: AlertDeliveryStatus
  limit?: number
}

const alertsBase = (orgId: string) => `/orgs/${segment(orgId)}/alerts`

export const alertsApi = {
  listRules: (orgId: string) =>
    http.get<{ items: AlertRule[] }>(alertsBase(orgId)),
  createRule: (orgId: string, body: CreateAlertRuleInput) =>
    http.post<{ alert_rule: AlertRule }>(alertsBase(orgId), body),
  updateRule: (orgId: string, ruleId: string, body: UpdateAlertRuleInput) =>
    http.patch<{ alert_rule: AlertRule }>(
      `${alertsBase(orgId)}/${segment(ruleId)}`,
      body
    ),
  deleteRule: (orgId: string, ruleId: string) =>
    http.delete<{ deleted: boolean }>(
      `${alertsBase(orgId)}/${segment(ruleId)}`
    ),
  testRule: (orgId: string, ruleId: string) =>
    http.post<TestAlertRuleResponse>(
      `${alertsBase(orgId)}/${segment(ruleId)}/test`
    ),
  listDeliveries: (orgId: string, query?: AlertDeliveriesQuery) =>
    http.get<{ items: AlertDelivery[] }>(
      `${alertsBase(orgId)}/deliveries`,
      safeQuery(query)
    ),
}
