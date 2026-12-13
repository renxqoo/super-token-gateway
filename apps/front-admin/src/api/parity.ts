import { type PlaygroundRequest } from '@gateway/ai/playground'
import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'
import {
  type ChannelHealth,
  type ChannelRuntimeOverride,
  type ChannelRuntimeOverrideMode,
} from './upstream'

export type AdminOrgSummary = {
  id: string
  slug: string
  name: string
  kind: 'PERSONAL' | 'ENTERPRISE'
  status: 'ACTIVE' | 'SUSPENDED'
  owner_user_id: string
  inference_sync_pending: boolean
  member_count: number
  billing_account_count: number
  enterprise_managed: boolean
  created_at: string
  updated_at: string
}

export type AdminMemberQuota = {
  available_atoms: string
  spent_atoms: string
  total_granted_atoms: string
}

export type AdminOrgMember = {
  user_id: string
  member_id: string
  email: string
  display_name: string
  role: string
  joined_at: string
  quota?: AdminMemberQuota
}

export type AdminOrgAccount = {
  id: string
  name: string
  currency: string
  enabled: boolean
  enterprise_managed: boolean
  gateway_synced?: boolean
  sync_status?: string
  created_at?: string
}

export type AdminOrgDetail = AdminOrgSummary & {
  billing_accounts: AdminOrgAccount[]
}

export type AdminApiKeyItem = {
  id: string
  billing_account_id: string
  billing_account_name: string
  currency: string
  org_id: string
  org_name?: string
  enterprise_member_id?: string | null
  member_display_name?: string | null
  member_email?: string | null
  name: string
  key_prefix: string
  role: string
  models: string[]
  operations: string[]
  rpm: number | null
  tpm: number | null
  tags: string[]
  enabled: boolean
  expires_at: string | null
  revoked_at: string | null
  spend_limit_atoms: string | null
  spend_limit_window: string
  sync_status: string
  created_at: string
}

export type AdminEnterpriseOpeningItem = {
  id: string
  name: string
  currency: string
  purpose: string
  email: string | null
  display_name: string | null
  status: string
  created_at: string
  completed_at: string | null
  expires_at: string | null
  revoked_at: string | null
  used_at: string | null
}

export type AdminTimeseriesPoint = {
  bucket: string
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

export type AdminGatewayHealth = {
  epoch?: number
  redis_connected?: boolean
  channels: JsonObject[]
} & JsonObject

export type AdminChannelProbeResult = {
  ok: boolean
  reachable: boolean
  http_status?: number | null
  latency_ms?: number
  probe_method?: string
  probe_path?: string
  response_excerpt?: string
  recovered?: boolean
  error?: string
}

export type ChannelHealthWindow = '15m' | '1h' | '6h' | '24h' | '7d'

type ChannelEffectiveStatus =
  | 'DISABLED'
  | 'DRAINED'
  | 'OPEN'
  | 'COOLDOWN'
  | 'SLOW_START'
  | 'DEWEIGHTED'
  | 'DEGRADED'
  | 'HEALTHY'

export type ChannelFailureBreakdown = {
  connect_error: number
  supplier_funding_failed: number
  upstream_quota_depleted: number
  auth_error: number
  rate_limited_429: number
  channel_saturated: number
  upstream_5xx: number
  logical_stream_error: number
  first_content_timeout: number
  stream_interrupted: number
  client_error: number
  client_aborted: number
}

type ChannelHealthMetrics = {
  attempts_total: number
  success_total: number
  complete_deliveries: number
  channel_failures_total: number
  complete_rate: number | null
  success_rate: number | null
  error_rate: number | null
  rate_limit_rate: number | null
  p50_ttft_ms: number | null
  p95_ttft_ms: number | null
  avg_ttft_ms: number | null
  avg_tps: number | null
  cache_hit_rate: number | null
  failures: ChannelFailureBreakdown
  failover_out_total: number
  failover_in_success_total: number
  in_place_cache_retries: number
  ambiguous_retry_blocked: number
  margin_guard_blocked: number
  subsidy_loss_by_currency: Record<string, string>
  input_tokens_total: number
  cached_input_tokens_total: number
  cache_write_tokens_total: number
  output_tokens_total: number
}

export type ChannelHealthStatusSlotState =
  'ok' | 'degraded' | 'outage' | 'empty'

export type ChannelHealthStatusSlot = {
  bucket_start: string
  bucket_end: string
  status: ChannelHealthStatusSlotState
  attempts: number
  complete_deliveries: number
  channel_failures: number
  rate_limited_429: number
  complete_rate: number | null
  failover_out: number
}

export type ChannelRouteHealthSlaItem = {
  route_id: string
  model: string
  upstream_model: string
  channel_id: string
  channel_name: string
  account_id: string
  account_name: string
  adapter_name: string | null
  priority: number
  weight: number
  enabled: boolean
  effective_status: ChannelEffectiveStatus
  state: ChannelHealth['state']
  open_remaining_ms?: number
  cooldown_remaining_ms?: number
  cooldown_reason?: string | null
  slow_start_ratio?: number
  slow_start_remaining_ms?: number
  probe_in_flight: boolean
  runtime_override?: ChannelHealth['runtime_override']
  in_flight?: number
  concurrency_utilization?: number
  latency_p99_ms?: number | null
  tps_p90?: number | null
  attempts_total: number
  complete_deliveries: number
  channel_failures_total: number
  rate_limited_429: number
  complete_rate: number | null
  failover_out_total: number
  subsidy_loss_atoms: string
  timeline?: ChannelHealthStatusSlot[]
}

export type RouteQuarantine = {
  route_id: string
  incident_id: string
  can_verify: boolean
  model: string
  operation: string
  reason: string
  scope: string
  retry_at_ms: number
  verification_in_progress: boolean
}

export type ChannelHealthSummaryItem = ChannelHealth &
  ChannelHealthMetrics & {
    channel_name: string
    account_id: string
    adapter_name: string | null
    channel_state: 'ACTIVE' | 'PAUSED' | 'DRAFT'
    effective_status: ChannelEffectiveStatus
    route_quarantines?: RouteQuarantine[]
    supplier_funding_cooldowns?: {
      currency: string
      minimum_atoms: string
      expires_at_epoch_ms: number
    }[]
    timeline?: ChannelHealthStatusSlot[]
  }

export type NodeChannelHealthReport = {
  node_id: string
  updated_at_ms: number
  channels: ChannelHealth[]
}

export type ChannelHealthSummaryResponse = {
  window: ChannelHealthWindow
  since: string
  total_channels: number
  overall: ChannelHealthMetrics
  summary_counts: {
    healthy: number
    degraded: number
    open: number
    cooldown: number
    slow_start: number
    drained: number
    deweighted: number
    disabled: number
  }
  channels: ChannelHealthSummaryItem[]
  routes?: ChannelRouteHealthSlaItem[]
  nodes: NodeChannelHealthReport[]
}

export type ChannelHealthTimeseriesPoint = ChannelHealthMetrics & {
  bucket: string
}

export type ChannelHealthTimeseriesResponse = {
  from: string
  to: string
  granularity: 'minute' | 'hour'
  items: ChannelHealthTimeseriesPoint[]
}

export type ChannelHealthEvent = {
  id: string
  occurred_at: string
  node_id: string
  channel_id: string | null
  account_id: string | null
  model: string | null
  event_type: string
  severity: 'info' | 'warn' | 'critical'
  reason: string | null
  detail: JsonObject
}

export type ChannelRuntimeOverrideInput = {
  mode: ChannelRuntimeOverrideMode
  weight_factor?: number
  expires_at?: string | null
  reason?: string | null
}

export type AdminChannelTestResult = {
  channel_id: string
  channel_name: string
  state: 'DRAFT' | 'ACTIVE' | 'PAUSED'
  sync_status: string
  mode: 'live' | 'dry_run'
  ok: boolean
  verified_connection_revision?: number | null
  health: JsonObject | null
  probe: AdminChannelProbeResult | null
  preview: JsonObject
}

export type OverviewActionItems = {
  pending_enterprise_apps: number
  point_orders_attention: number
  point_attention: {
    awaiting_credit: number
    payment_review: number
    bonus_failures: number
    payment_exceptions: number
    refunds_in_progress: number
  }
  reconciliation_pending: number | null
  supplier_overruns_pending: number | null
  receipt_reviews_pending?: number | null
  sync_failures: number
  sync_pending: number
  usage_projection_latest_at: string | null
}

export const parityApi = {
  getOverviewActionItems: () =>
    http.get<OverviewActionItems>('/overview/action-items'),
  getGatewayHealth: () => http.get<AdminGatewayHealth>('/gateway/health'),
  listPricingModifiers: (query?: { layer?: string; enabled?: string }) =>
    http.get<{ items: JsonObject[] }>('/pricing-modifiers', query),
  upsertPricingModifier: (body: JsonObject) =>
    http.put<JsonObject>('/pricing-modifiers', body),
  listFxRates: (query?: { base_currency?: string; quote_currency?: string }) =>
    http.get<{ items: JsonObject[] }>('/fx-rates', query),
  cancelFxRate: (id: string) =>
    http.post<JsonObject>(`/fx-rates/${segment(id)}/cancel`, {}),
  upsertFxRate: (body: JsonObject) => http.post<JsonObject>('/fx-rates', body),
  simulatePricing: (body: JsonObject) =>
    http.post<JsonObject>('/pricing/simulate', body),
  submitReconciliationReceipt: (body: JsonObject) =>
    http.post<{ results: { attempt_id: string; status: string }[] }>(
      '/finance/reconciliation/receipts',
      body
    ),
  reviewReconciliationReceipt: (attemptId: string, body: JsonObject) =>
    http.post<JsonObject>(
      `/finance/reconciliation/receipts/${segment(attemptId)}/review`,
      body
    ),
  getPluginRelease: (releaseId: string) =>
    http.get<JsonObject>(`/plugin-releases/${segment(releaseId)}`),
  testPlugin: (pluginId: string, body: JsonObject) =>
    http.post<JsonObject>(`/plugins/${segment(pluginId)}/test`, body),
  listOrgs: (
    query: PageQuery & { search?: string; kind?: string; status?: string }
  ) => http.get<OffsetPage<AdminOrgSummary>>('/orgs', query),
  getOrg: (orgId: string) =>
    http.get<AdminOrgDetail>(`/orgs/${segment(orgId)}`),
  listOrgMembers: (
    orgId: string,
    query: PageQuery & {
      search?: string
      role?: string
      billing_account_id?: string
    }
  ) =>
    http.get<
      OffsetPage<AdminOrgMember> & {
        quota_currency?: string
        quota_unavailable?: boolean
      }
    >(`/orgs/${segment(orgId)}/members`, query),
  listEnterpriseOpenings: (query: PageQuery) =>
    http.get<OffsetPage<AdminEnterpriseOpeningItem>>(
      '/enterprise-openings',
      query
    ),
  listApiKeys: (
    query: PageQuery & {
      billing_account_id?: string
      search?: string
      include_revoked?: string
    }
  ) => http.get<OffsetPage<AdminApiKeyItem>>('/api-keys', query),
  updateApiKey: (
    keyId: string,
    body: {
      name?: string
      enabled?: boolean
      rpm?: number | null
      tpm?: number | null
      tags?: string[]
      spend_limit_atoms?: string | null
      spend_limit_window?: 'LIFETIME' | 'DAILY' | 'MONTHLY'
    }
  ) => http.patch<JsonObject>(`/api-keys/${segment(keyId)}`, body),
  revokeApiKey: (keyId: string) =>
    http.delete<JsonObject>(`/api-keys/${segment(keyId)}`),
  getAnalyticsTimeseries: (query: {
    granularity?: 'day' | 'hour'
    currency?: string
    billing_account_id?: string
    from?: string
    to?: string
  }) =>
    http.get<{ granularity: string; items: AdminTimeseriesPoint[] }>(
      '/analytics/timeseries',
      query
    ),
  testChannel: (
    channelId: string,
    body?: {
      mode?: 'live' | 'dry_run'
      probe_mode?: 'models' | 'chat_minimal' | 'balance'
      route_id?: string
      incident_id?: string
      upstream_model?: string
      operation?: string
      timeout_ms?: number
      recover_on_success?: boolean
    }
  ) =>
    http.post<AdminChannelTestResult>(
      `/channels/${segment(channelId)}/test`,
      body ?? {}
    ),
  getChannelHealthSummary: (query?: {
    window?: ChannelHealthWindow
    channel_id?: string
    model?: string
    node_id?: string
  }) =>
    http.get<ChannelHealthSummaryResponse>('/channels/health/summary', query),
  getChannelHealthTimeseries: (query?: {
    from?: string
    to?: string
    window?: ChannelHealthWindow
    granularity?: 'minute' | 'hour'
    channel_id?: string
    model?: string
    node_id?: string
  }) =>
    http.get<ChannelHealthTimeseriesResponse>(
      '/channels/health/timeseries',
      query
    ),
  getChannelHealthEvents: (query?: {
    channel_id?: string
    event_type?: string
    severity?: string
    limit?: number
    before_occurred_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: ChannelHealthEvent[]
      next_cursor: { before_occurred_at: string; before_id: string } | null
    }>('/channels/health/events', query),
  setChannelRuntimeOverride: (
    channelId: string,
    body: ChannelRuntimeOverrideInput
  ) =>
    http.put<{ override: ChannelRuntimeOverride; config_epoch: number }>(
      `/channels/${segment(channelId)}/runtime-override`,
      body
    ),
  resetChannelCircuit: (channelId: string, body?: { reason?: string }) =>
    http.post<{ ok: boolean; channel: JsonObject }>(
      `/channels/${segment(channelId)}/circuit/reset`,
      body ?? {}
    ),
  runPlayground: (body: PlaygroundRequest, signal: AbortSignal) =>
    http.postPlayground('/playground/completions', body, signal),
}
