import { http } from './client'
import { segment, type JsonObject, type KeysetCursor } from './shared'

export type UpstreamBalanceItem = {
  currency: string
  total: string
  granted?: string
  topped_up?: string
}

export type UpstreamBalanceSnapshot = {
  status: 'ok' | 'unsupported' | 'error'
  balances: UpstreamBalanceItem[]
  currency: string | null
  balance: string | null
  checked_at: string
  error_message?: string | null
  raw_detail?: JsonObject
}

export type ChannelTestInput = {
  channel_key_id?: string
  secret?: string
  upstream_model?: string
  mode?: 'models' | 'chat_minimal'
}

export type ChannelTestResult = {
  ok: boolean
  http_status: number | null
  latency_ms: number
  error_code: string | null
  error_message: string | null
  models_count?: number | null
  tested_at: string
}

export type ChannelForcedStatus = 'NORMAL' | 'DRAINING' | 'DISABLED'

export type ChannelRuntimeOverride = {
  channel_id: string
  forced_status: ChannelForcedStatus
  weight_override: number | null
  priority_override: number | null
  reason: string | null
  expires_at: string | null
  updated_by_user_id: string | null
  updated_at: string
}

export type UpsertChannelRuntimeOverrideInput = {
  forced_status: ChannelForcedStatus
  weight_override?: number | null
  priority_override?: number | null
  reason?: string | null
  expires_at?: string | null
}

export type ChannelHealthEventType =
  | 'PROBE_OK'
  | 'PROBE_FAIL'
  | 'CIRCUIT_OPEN'
  | 'CIRCUIT_RESET'
  | 'SOFT_BUDGET_DISABLED'
  | 'RUNTIME_OVERRIDE'

export type ChannelHealthEvent = {
  id: string
  channel_id: string
  channel_key_id: string | null
  channel_name?: string | null
  channel_key_label?: string | null
  event_type: ChannelHealthEventType
  http_status: number | null
  latency_ms: number | null
  error_code: string | null
  detail: JsonObject
  created_at: string
}

export type ChannelHealthWindow = '15m' | '1h' | '6h' | '24h' | '7d'

export type ChannelHealthStatus =
  | 'healthy'
  | 'degraded'
  | 'open'
  | 'draining'
  | 'disabled'
  | 'auto_disabled'

export type ChannelHealthMetrics = {
  request_count: number
  error_count: number
  error_rate: number
  avg_latency_ms: number | null
  avg_ttft_ms: number | null
  supplier_cost_usd_atoms: string
}

export type ChannelHealthSummaryItem = {
  channel_id: string
  channel_name: string
  provider_preset: string
  enabled: boolean
  status: ChannelHealthStatus
  priority: number
  weight: number
  auto_disabled_reason: string | null
  soft_budget_usd_atoms: string | null
  soft_budget_currency: string
  soft_budget_window: 'DAILY' | 'MONTHLY' | null
  upstream_balance_snapshot: UpstreamBalanceSnapshot | null
  keys: {
    total: number
    enabled: number
    healthy: number
    cooled: number
  }
  runtime_override: ChannelRuntimeOverride | null
  metrics: ChannelHealthMetrics
  metrics_24h: ChannelHealthMetrics
  last_event: ChannelHealthEvent | null
}

export type ChannelHealthTimeseriesPoint = {
  bucket: string
  request_count: number
  error_count: number
  error_rate: number
  avg_latency_ms: number | null
  p95_latency_ms: number | null
  avg_ttft_ms: number | null
  p95_ttft_ms: number | null
}

export type ChannelHealthTimeseriesResponse = {
  channel_id: string | null
  from: string
  to: string
  bucket: 'hour' | 'day'
  items: ChannelHealthTimeseriesPoint[]
}

export type ChannelCircuitResetResult = {
  channel_id: string
  reset_keys: number
  event_id: string
  config_epoch: number
}

export const channelHealthApi = {
  testChannel: (channelId: string, body?: ChannelTestInput) =>
    http.post<ChannelTestResult>(
      `/channels/${segment(channelId)}/test`,
      body && typeof body === 'object' ? body : {}
    ),
  refreshBalance: (channelId: string, body?: { channel_key_id?: string }) =>
    http.post<{
      channel_id: string
      upstream_balance_snapshot: UpstreamBalanceSnapshot
    }>(
      `/channels/${segment(channelId)}/balance/refresh`,
      body && typeof body === 'object' ? body : {}
    ),
  getSummary: (query?: {
    channel_id?: string
    window?: ChannelHealthWindow
  }) =>
    http.get<{
      window: ChannelHealthWindow
      items: ChannelHealthSummaryItem[]
    }>('/channels/health/summary', query),
  getTimeseries: (query?: {
    channel_id?: string
    from?: string
    to?: string
    bucket?: 'hour' | 'day'
  }) =>
    http.get<ChannelHealthTimeseriesResponse>(
      '/channels/health/timeseries',
      query
    ),
  listEvents: (query?: {
    channel_id?: string
    event_type?: ChannelHealthEventType
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: ChannelHealthEvent[]
      next_cursor: KeysetCursor | null
    }>('/channels/health/events', query),
  resetCircuit: (channelId: string) =>
    http.post<ChannelCircuitResetResult>(
      `/channels/${segment(channelId)}/circuit/reset`,
      {}
    ),
  upsertRuntimeOverride: (
    channelId: string,
    body: UpsertChannelRuntimeOverrideInput
  ) =>
    http.put<{ override: ChannelRuntimeOverride }>(
      `/channels/${segment(channelId)}/runtime-override`,
      body
    ),
  deleteRuntimeOverride: (channelId: string) =>
    http.delete<{ channel_id: string; deleted: boolean }>(
      `/channels/${segment(channelId)}/runtime-override`
    ),
}
