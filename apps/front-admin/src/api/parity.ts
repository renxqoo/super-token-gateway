import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'

export type AdminOrgSummary = {
  id: string
  slug: string
  name: string
  kind: 'PERSONAL' | 'TEAM' | 'ENTERPRISE'
  status: 'ACTIVE' | 'SUSPENDED'
  owner_user_id: string
  inference_sync_pending: boolean
  member_count: number
  billing_account_count: number
  enterprise_managed: boolean
  created_at: string
  updated_at: string
}

export type AdminOrgDetail = AdminOrgSummary & {
  members: {
    user_id: string
    member_id: string
    email: string
    display_name: string
    role: string
    joined_at: string
  }[]
  billing_accounts: JsonObject[]
}

export type AdminApiKeyItem = {
  id: string
  billing_account_id: string
  billing_account_name: string
  currency: string
  org_id: string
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
  error?: string
}

export type AdminChannelTestResult = {
  channel_id: string
  channel_name: string
  enabled: boolean
  sync_status: string
  mode: 'live' | 'dry_run'
  ok: boolean
  health: JsonObject | null
  probe: AdminChannelProbeResult | null
  preview: JsonObject
}

export type AdminPlaygroundProtocol =
  | 'chat'
  | 'responses'
  | 'messages'
  | 'gemini'
  | 'images'
  | 'videos'
  | 'speech'
  | 'music'
  | 'embeddings'
  | 'rerank'

export const parityApi = {
  getGatewayHealth: () => http.get<AdminGatewayHealth>('/gateway/health'),
  listPricingModifiers: (query?: { layer?: string; enabled?: string }) =>
    http.get<{ items: JsonObject[] }>('/pricing-modifiers', query),
  upsertPricingModifier: (body: JsonObject) =>
    http.put<JsonObject>('/pricing-modifiers', body),
  listFxRates: (query?: { base_currency?: string; quote_currency?: string }) =>
    http.get<{ items: JsonObject[] }>('/fx-rates', query),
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
      upstream_model?: string
      operation?: string
      timeout_ms?: number
    }
  ) =>
    http.post<AdminChannelTestResult>(
      `/channels/${segment(channelId)}/test`,
      body ?? {}
    ),
  resetChannelCircuit: (channelId: string, body?: { reason?: string }) =>
    http.post<{ ok: boolean; channel: JsonObject }>(
      `/channels/${segment(channelId)}/circuit/reset`,
      body ?? {}
    ),
  runPlayground: (
    body: {
      protocol: AdminPlaygroundProtocol
      model: string
      api_key: string
      stream?: boolean
      body: JsonObject
    },
    signal?: AbortSignal
  ) => http.post<JsonObject>('/playground/completions', body, { signal }),
  runPlaygroundStream: (body: JsonObject, signal: AbortSignal) =>
    http.postStream('/playground/completions', body, signal),
}
