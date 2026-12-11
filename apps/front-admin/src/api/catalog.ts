import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject, type Rates, type SyncedRow } from './shared'

export type PricingSide = 'CUSTOMER' | 'SUPPLIER'
type PricingBasis = 'PROVIDER_USAGE' | 'REQUEST_COMPLETION' | 'INPUT_CHARACTERS'
export type RoutingStrategy = 'WEIGHTED' | 'ROUND_ROBIN' | 'LEAST_LATENCY'

export type PricingTemplate = SyncedRow & {
  id: string
  name: string
  side: PricingSide
  currency: string
  basis: PricingBasis
  rates: Rates
  ceilings: Record<string, string>
  pricingSpec?: JsonObject | null
  currentPriceVersionId: string | null
  pendingPriceVersionId: string | null
  pendingPriceRevision: number | null
  boundRouteCount?: number
}

type PricingTemplateInput = Pick<
  PricingTemplate,
  'name' | 'basis' | 'rates' | 'ceilings'
> & { pricing_spec?: JsonObject | null }

type AdaptiveRoutingProfile =
  'balanced' | 'cost_first' | 'experience_first' | 'availability_first'

export type AdaptiveRouting =
  | false
  | null
  | {
      operations: string[]
      mode: 'observe' | 'active'
      execution_policy: 'route' | 'protected'
      profile?: AdaptiveRoutingProfile
      first_content_target_ms: number
      exploration_rate?: number
      slow_start_window_ms?: number
      cache_affinity_min_tokens?: number
      fallback_margin_policy?: {
        default_mode: 'no_loss' | 'budgeted_subsidy' | 'availability_first'
        currency?: string
        max_loss_bps?: number
        max_loss_per_request_atoms?: string
        max_loss_per_hour_atoms?: string
        customer_group_overrides?: JsonObject
      }
      supplier_reserve_limit?: { currency: string; atoms: string }
      context_window_fallbacks?: string[]
      content_policy_fallbacks?: string[]
    }

export type RoutePriceVersion = Pick<
  PricingTemplate,
  'id' | 'currency' | 'rates' | 'basis'
> & { templateName: string | null; pricing_spec?: JsonObject | null }

export type CatalogModel = SyncedRow & {
  enabledRouteCount?: number
  name: string
  displayName: string
  providerBrand: string
  description: string
  contextLength: number | null
  maxOutputTokens: number
  operations: string[]
  routingStrategy: RoutingStrategy
  adaptiveRouting: AdaptiveRouting
  tags: string[]
  marketPriceVersionId: string | null
  marketPriceTemplateName?: string | null
  marketPrice?: { id: string; currency: string; rates: Rates } | null
  isPublic: boolean
  enabled: boolean
  pendingReleaseId: string | null
}

export type ModelInput = {
  name: string
  display_name: string
  provider_brand: string
  description: string
  context_length: number | null
  max_output_tokens: number
  operations: string[]
  routing_strategy: RoutingStrategy
  adaptive_routing?: AdaptiveRouting
  tags: string[]
  market_price_version_id?: string | null
  is_public: boolean
  enabled: boolean
}

export type ModelRoute = SyncedRow & {
  id: string
  modelName: string
  channelId: string
  channelName?: string | null
  upstreamModel: string
  operationAllowlist: string[] | null
  effectiveOperations?: string[]
  priority: number
  weight: number
  billingPriceId: string
  billingTemplateName?: string | null
  billingCurrency?: string | null
  billingRates?: Rates | null
  costVersionId: string
  costTemplateName?: string | null
  costCurrency?: string | null
  costRates?: Rates | null
  requestPolicy: JsonObject
  adapterOverrides: JsonObject
  retryPolicy: JsonObject
  enabled: boolean
  pendingReleaseId: string | null
}

export type RouteInput = {
  channel_id: string
  upstream_model: string
  operation_allowlist: string[] | null
  priority: number
  weight: number
  billing_price_id?: string
  billing_template_id?: string
  cost_version_id?: string
  cost_template_id?: string
  request_policy: JsonObject
  adapter_overrides: JsonObject
  retry_policy: JsonObject
  enabled: boolean
}

export type PricingOverride = SyncedRow & {
  id: string
  billingAccountId: string
  modelName: string
  operation: string
  overrideKind: 'EXACT_PRICE' | 'MULTIPLIER'
  billingPriceId: string | null
  multiplierNumerator: string | null
  multiplierDenominator: string | null
  enabled: boolean
}

export type PricingOverrideInput = {
  billing_account_id: string
  model_name: string
  operation: string
  override_kind: 'EXACT_PRICE' | 'MULTIPLIER'
  billing_price_id?: string
  billing_template_id?: string
  multiplier_numerator?: string
  multiplier_denominator?: string
  enabled: boolean
}

export const catalogApi = {
  getPriceVersion: (id: string) =>
    http.get<RoutePriceVersion>(`/pricing-templates/versions/${segment(id)}`),
  listPricingTemplates: (
    query: PageQuery & { search?: string; side?: string; currency?: string }
  ) => http.get<OffsetPage<PricingTemplate>>('/pricing-templates', query),
  createPricingTemplate: (
    body: PricingTemplateInput & { side: PricingSide; currency: string }
  ) => http.post<PricingTemplate>('/pricing-templates', body),
  updatePricingTemplate: (id: string, body: PricingTemplateInput) =>
    http.patch<PricingTemplate>(`/pricing-templates/${segment(id)}`, body),
  listModels: (
    query: PageQuery & {
      search?: string
      brand?: string
      is_public?: string
      enabled?: string
    }
  ) => http.get<OffsetPage<CatalogModel>>('/models', query),
  createModel: (body: ModelInput) => http.post<CatalogModel>('/models', body),
  updateModel: (name: string, body: Partial<Omit<ModelInput, 'name'>>) =>
    http.patch<CatalogModel>(`/models/${segment(name)}`, body),
  listRoutes: (
    query: PageQuery & {
      search?: string
      model_name?: string
      channel_id?: string
      enabled?: string
    }
  ) => http.get<OffsetPage<ModelRoute>>('/routes', query),
  createRoute: (body: RouteInput & { model_name: string }) =>
    http.post<ModelRoute>('/routes', body),
  updateRoute: (
    id: string,
    body: Partial<RouteInput> & { expected_revision?: number }
  ) => http.patch<ModelRoute>(`/routes/${segment(id)}`, body),
  listPricingOverrides: (query: PageQuery & { billing_account_id?: string }) =>
    http.get<OffsetPage<PricingOverride>>('/pricing-overrides', query),
  savePricingOverride: (body: PricingOverrideInput) =>
    http.put<PricingOverride>('/pricing-overrides', body),
  reconcileSync: () =>
    http.post<{ synced: number; failed: number }>('/sync/reconcile'),
}
