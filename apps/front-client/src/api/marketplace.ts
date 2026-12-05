import { http } from './client'
import { segment, type JsonObject, type Rates } from './shared'

export type MarketplaceOverrideApplied = {
  id: string
  override_kind: 'EXACT_PRICE' | 'MULTIPLIER'
  multiplier_numerator: string | null
  multiplier_denominator: string | null
  billing_price_id: string | null
}

export type MarketplacePricing = {
  currency: string
  list_rates: Rates
  list_currency?: string
  effective_rates: Rates
  override_applied: MarketplaceOverrideApplied | null
}

export type MarketplaceModel = {
  name: string
  display_name: string
  provider_brand: string
  description: string
  category: string
  context_length: number | null
  max_output_tokens: number | null
  operations: string[]
  tags: string[]
  pricing: MarketplacePricing | null
}

export type MarketplaceModelDetail = MarketplaceModel & {
  pricing_by_operation: Record<string, MarketplacePricing>
  sdk_snippets: Record<string, string>
}

export type ModelEndpointItem = {
  id: string
  channel_id: string
  channel_name: string
  provider: string
  upstream_model: string
  operations: string[]
  priority: number
  weight: number
  zdr: boolean
  data_collection: string
  quantization: string | null
  tags: string[]
  status: string
  ewma_latency_ms: number | null
  ewma_tokens_per_sec: number | null
  pricing: {
    currency: string
    rates: Rates
  }
}

export type ModelEndpointsResponse = {
  model: string
  display_name: string
  context_length: number
  max_output_tokens: number
  endpoints: ModelEndpointItem[]
}

export type ProviderSort = 'default' | 'price' | 'latency' | 'throughput'

export type PlaygroundProtocol =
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

export type PlaygroundPreset = {
  id: string
  name: string
  protocol: PlaygroundProtocol
  model: string
  system_prompt: string
  temperature: number
  max_tokens: number
} & JsonObject

type PlaygroundRequest = {
  protocol: PlaygroundProtocol
  model: string
  api_key?: string
  stream?: boolean
  body: JsonObject
}

export type RoutingPreferences = {
  billing_account_id: string
  default_provider_sort: ProviderSort
  allowed_providers: string[]
  ignored_providers: string[]
  fallback_models: string[]
  zdr_only: boolean
  playground_presets: PlaygroundPreset[]
  gateway_synced?: boolean
  updated_at: string | null
}

export const marketplaceApi = {
  listModels: (query?: {
    category?: string
    operation?: string
    search?: string
    billing_account_id?: string
  }) =>
    http.get<{ items: MarketplaceModel[]; total: number }>('/models', query),
  getModel: (name: string, query?: { billing_account_id?: string }) =>
    http.get<MarketplaceModelDetail>(`/models/${segment(name)}`, query),
  getModelEndpoints: (name: string) =>
    http.get<ModelEndpointsResponse>(`/models/${segment(name)}/endpoints`),
  invokePlayground: (
    billingAccountId: string,
    body: PlaygroundRequest,
    signal?: AbortSignal
  ) =>
    http.post<JsonObject>(
      `/billing-accounts/${segment(billingAccountId)}/playground/invoke`,
      body,
      { signal }
    ),
  streamPlayground: (
    billingAccountId: string,
    body: PlaygroundRequest,
    signal: AbortSignal
  ) =>
    http.postStream(
      `/billing-accounts/${segment(billingAccountId)}/playground/invoke`,
      body,
      signal
    ),
  getPreferences: (billingAccountId: string) =>
    http.get<RoutingPreferences>(
      `/billing-accounts/${segment(billingAccountId)}/preferences`
    ),
  updatePreferences: (
    billingAccountId: string,
    body: Partial<
      Omit<
        RoutingPreferences,
        'billing_account_id' | 'updated_at' | 'gateway_synced'
      >
    >
  ) =>
    http.put<RoutingPreferences>(
      `/billing-accounts/${segment(billingAccountId)}/preferences`,
      body
    ),
}
