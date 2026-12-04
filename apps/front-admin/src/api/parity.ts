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
  org_id: string
  name: string
  key_prefix: string
  role: string
  models: string[]
  operations: string[]
  enabled: boolean
  expires_at: string | null
  spend_limit_atoms: string | null
  spend_limit_window: string
  sync_status: string
  created_at: string
}

export type AdminEnterpriseOpeningItem = {
  id: string
  name: string
  currency: string
  email: string
  status: string
  organization_id: string | null
  billing_account_id: string | null
  created_at: string
  completed_at: string | null
  expires_at: string | null
}

export type AdminTimeseriesPoint = {
  bucket: string
  currency: string
  request_count: number
  customer_atoms: string
  customer_decimal: string
  input_tokens: number
  output_tokens: number
  cached_input_tokens: number
  reasoning_tokens: number
}

export type AdminGatewayHealth = {
  epoch?: number
  redis_connected?: boolean
  channels: JsonObject[]
} & JsonObject

export type AdminChannelTestResult = {
  channel_id: string
  channel_name: string
  enabled: boolean
  sync_status: string
  ok: boolean
  health: JsonObject | null
  preview: JsonObject
}

export const parityApi = {
  getGatewayHealth: () => http.get<AdminGatewayHealth>('/gateway/health'),
  listPricingModifiers: () =>
    http.get<{ items: JsonObject[] }>('/pricing-modifiers'),
  upsertPricingModifier: (body: JsonObject) =>
    http.put<JsonObject>('/pricing-modifiers', body),
  listFxRates: () => http.get<{ items: JsonObject[] }>('/fx-rates'),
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
    query: PageQuery & { billing_account_id?: string; search?: string }
  ) => http.get<OffsetPage<AdminApiKeyItem>>('/api-keys', query),
  updateApiKey: (keyId: string, body: { name?: string; enabled?: boolean }) =>
    http.patch<JsonObject>(`/api-keys/${segment(keyId)}`, body),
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
  testChannel: (channelId: string) =>
    http.post<AdminChannelTestResult>(`/channels/${segment(channelId)}/test`),
  runPlayground: (
    body: {
      protocol: 'chat' | 'responses' | 'messages' | 'gemini'
      model: string
      api_key: string
      body: JsonObject
    },
    signal?: AbortSignal
  ) => http.post<JsonObject>('/playground/completions', body, { signal }),
}
