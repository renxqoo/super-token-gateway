import { http } from './client'
import { segment, type JsonObject, type Rates } from './shared'

export type MarketplacePricing = {
  currency: string
  list_rates: Rates
  effective_rates: Rates
  has_override: boolean
  override_kind?: string | null
  multiplier?: string | null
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

export type ProviderSort = 'default' | 'price' | 'latency' | 'throughput'

export type PlaygroundPreset = {
  id: string
  name: string
  protocol: 'chat' | 'responses' | 'messages' | 'gemini'
  model: string
  system_prompt: string
  temperature: number
  max_tokens: number
} & JsonObject

export type RoutingPreferences = {
  billing_account_id: string
  default_provider_sort: ProviderSort
  allowed_providers: string[]
  ignored_providers: string[]
  fallback_models: string[]
  zdr_only: boolean
  playground_presets: PlaygroundPreset[]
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
  invokePlayground: (
    billingAccountId: string,
    body: {
      protocol: 'chat' | 'responses' | 'messages' | 'gemini'
      model: string
      api_key?: string
      body: JsonObject
    },
    signal?: AbortSignal
  ) =>
    http.post<JsonObject>(
      `/billing-accounts/${segment(billingAccountId)}/playground/invoke`,
      body,
      { signal }
    ),
  getPreferences: (billingAccountId: string) =>
    http.get<RoutingPreferences>(
      `/billing-accounts/${segment(billingAccountId)}/preferences`
    ),
  updatePreferences: (
    billingAccountId: string,
    body: Partial<Omit<RoutingPreferences, 'billing_account_id' | 'updated_at'>>
  ) =>
    http.put<RoutingPreferences>(
      `/billing-accounts/${segment(billingAccountId)}/preferences`,
      body
    ),
}
