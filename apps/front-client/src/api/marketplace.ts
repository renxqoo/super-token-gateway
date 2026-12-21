import { type PlaygroundRequest } from '@gateway/ai/playground'
import { http } from './client'
import { segment } from './shared'

export type ModelPricingRates = {
  input?: string
  output?: string
  cache_read?: string
  cache_write_5m?: string
  cache_write_1h?: string
  reasoning?: string
  image?: string
}

export type MarketplaceModelPricing = {
  version: number
  customer_rates_usd: ModelPricingRates
  customer_rates_points: ModelPricingRates | null
}

export type MarketplaceModel = {
  id: string
  public_id: string
  display_name: string
  provider_family: string
  capabilities: string[]
  context_window: number
  max_output_tokens: number
  enabled: boolean
  created_at: string
  available_routes: number
  pricing: MarketplaceModelPricing | null
}

export const marketplaceApi = {
  listModels: (query?: { capability?: string }) =>
    http.get<{ items: MarketplaceModel[] }>('/models', query),
  invokePlayground: (
    orgId: string,
    body: PlaygroundRequest,
    signal: AbortSignal
  ) =>
    http.postPlayground(
      `/orgs/${segment(orgId)}/playground/proxy`,
      body,
      signal
    ),
}
