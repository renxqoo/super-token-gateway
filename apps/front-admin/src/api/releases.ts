import { type RoutingStrategy } from './catalog'
import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type ConfigNode, type JsonObject } from './shared'

export type ConfigReleaseKind = 'PLUGIN' | 'ROUTE' | 'MODEL'

export type ConfigReleaseHistoryItem = {
  id: string
  kind: ConfigReleaseKind
  model_name: string | null
  actor: string
  config_epoch: number
  expected_nodes: string[]
  changes: JsonObject[]
  rollback_of: string | null
  created_at: string
  ack_summary: {
    expected_count: number
    applied_count: number
    superseded_count: number
    pending_count: number
    offline_count: number
  }
}

export type OnboardingRelease = {
  id: string
  expected_epoch: number
  model: {
    name: string
    display_name: string
    provider_brand: string
    description: string
    context_length?: number | null
    max_output_tokens: number
    operations: string[]
    routing_strategy: RoutingStrategy
    tags: string[]
    is_public: boolean
  }
  billing_price_id: string
  deployments: {
    id: string
    channel_id: string
    upstream_model: string
    operation_allowlist?: string[] | null
    cost_version_id: string
    priority: number
    weight: number
  }[]
}

export type OnboardingQuote = {
  route_id: string
  operation: string
  currency: string
  billing_account_id?: string
  execution_mode: 'SYNC' | 'BATCH'
  usage: Record<string, string>
  input_characters?: string
  output_bound?: number
  estimated_input_tokens?: number
  images?: number
  rated_at?: string
  service_tier?: string
  region?: string
  attrs?: JsonObject
  margin_policy?: JsonObject
}

type CostBreakdown = { currency: string; total_atoms: string }

export type OnboardingPreview = {
  config_epoch: number
  route_id: string
  rated_at: string
  customer_snapshot: JsonObject
  supplier_snapshot: JsonObject
  customer_breakdown?: CostBreakdown
  supplier_breakdown?: CostBreakdown
  customer_reservation?: JsonObject
  supplier_reservation?: JsonObject
  margin?: {
    comparable: boolean
    customer_currency: string
    gross_margin_atoms: string | null
    margin_bps: string | null
    allowed: boolean
    reason?: string | null
  }
}

export type OnboardingResult = {
  id: string
  state: 'PENDING' | 'COMMITTED'
  model_name?: string
  config_epoch?: number
  expected_nodes?: string[]
  local_applied_epoch?: number
  nodes?: ConfigNode[]
  customer_price_id?: string
  current_configuration?: 'PENDING' | 'ACTIVE' | 'CHANGED'
}

export type RoutingDeployment = {
  id: string
  channel_id: string
  upstream_model: string
  effective_operations: string[]
  operation_allowlist: string[] | null
  billing_price_id: string
  cost_version_id: string
  enabled: boolean
  priority: number
  weight: number
  source_revision: number
}

export type RouteReleaseInput = {
  id: string
  expected_epoch: number
  targets: {
    route_id: string
    expected_revision: number
    priority: number
    weight: number
  }[]
}

type ReleasedRoute = {
  id: string
  priority: number
  weight: number
  source_revision: number
}

export type RouteReleaseChange = {
  before: ReleasedRoute
  after: ReleasedRoute
  definition_digest: string
}

export type RouteReleaseResult = {
  id: string
  state?: 'PENDING'
  model_name?: string
  config_epoch?: number
  expected_nodes?: string[]
  local_applied_epoch?: number
  nodes?: ConfigNode[]
  changes?: RouteReleaseChange[]
  rollback_of?: string | null
}

const modelPath = (model: string) => `/models/${segment(model)}`

export const releasesApi = {
  listReleases: (
    query?: PageQuery & { kind?: ConfigReleaseKind; model_name?: string }
  ) =>
    http.get<
      OffsetPage<ConfigReleaseHistoryItem> & { local_applied_epoch?: number }
    >('/releases', query),
  getEpoch: () => http.get<{ config_epoch: number }>('/models/onboarding'),
  validateOnboarding: (body: OnboardingRelease) =>
    http.post<{ config_epoch: number; customer_price_id: string }>(
      '/models/onboarding/validate',
      body
    ),
  previewOnboarding: (body: {
    release: OnboardingRelease
    quote: OnboardingQuote
  }) => http.post<OnboardingPreview>('/models/onboarding/preview', body),
  publishOnboarding: (body: OnboardingRelease) =>
    http.post<OnboardingResult>('/models/onboarding', body),
  getOnboarding: (model: string, id: string) =>
    http.getResult<OnboardingResult>(
      `${modelPath(model)}/onboarding/${segment(id)}`
    ),
  getRouting: (model: string) =>
    http.get<{
      model_name: string
      config_epoch: number
      routes: RoutingDeployment[]
    }>(`${modelPath(model)}/routing`),
  validateRouteRelease: (model: string, body: RouteReleaseInput) =>
    http.post<{ config_epoch: number; changes: RouteReleaseChange[] }>(
      `${modelPath(model)}/route-releases/validate`,
      body
    ),
  publishRouteRelease: (model: string, body: RouteReleaseInput) =>
    http.post<RouteReleaseResult>(`${modelPath(model)}/route-releases`, body),
  getRouteRelease: (model: string, id: string) =>
    http.getResult<RouteReleaseResult>(
      `${modelPath(model)}/route-releases/${segment(id)}`
    ),
  rollbackRouteRelease: (
    model: string,
    id: string,
    body: { id: string; expected_epoch: number }
  ) =>
    http.post<RouteReleaseResult>(
      `${modelPath(model)}/route-releases/${segment(id)}/rollback`,
      body
    ),
}
