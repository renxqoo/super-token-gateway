import { type PlaygroundRequest } from '@gateway/ai/playground'
import {
  type AttrValue,
  type Dimension,
  type Operation,
} from '@gateway/ai/values'
import {
  type ExecutionMode,
  type ModifierKind,
  type ModifierLayer,
  type PricingSide,
  type PricingSpec,
  type Rational,
  type StackingPolicy,
  type TimeWindow,
} from '@gateway/kernel'
import { http } from './client'
import { type CurrencyView } from './currencies'
import { segment } from './shared'

export type PricingBasis =
  'PROVIDER_USAGE' | 'INPUT_CHARACTERS' | 'REQUEST_COMPLETION'

export type MarketplaceDisplayRates = {
  currency: string
  source_currency: string
  fx_applied: boolean
  fx_atom_rate?: Rational
  operation: string
  basis: PricingBasis
  pricing_mode?: 'STANDARD' | 'FORMULA'
  unit_label?: string
  input?: string
  output?: string
  cache_read?: string
  cache_write_5m?: string
  cache_write_1h?: string
  reasoning?: string
  image?: string
  video_second?: string
  audio_second?: string
  character?: string
  request?: string
}

export type PublicRateCardView = {
  id: string
  operation: Operation | '*' | string
  currency: string
  basis: PricingBasis
  rates: Partial<Record<Dimension, Rational>>
  ceilings: Partial<Record<Dimension, string>>
  pricing_spec: PricingSpec
  version: number
  effective_from: string
}

export type PublicTimeWindowModifierMatch = {
  side?: PricingSide
  currency?: string
  model?: string
  operation?: Operation | '*' | string
  execution_mode?: ExecutionMode
  service_tier?: string
  region?: string
  attrs?: Record<string, AttrValue>
}

export type PublicTimeWindowModifierView = {
  id: string
  name: string
  layer: ModifierLayer
  kind: ModifierKind
  stacking: StackingPolicy
  priority: number
  time_windows: TimeWindow[]
  match: PublicTimeWindowModifierMatch
  multiplier_numerator: string | null
  multiplier_denominator: string | null
  active_now: boolean
}

export type MarketplaceModelPricing = {
  display_currency: string
  customer_rates: MarketplaceDisplayRates | null
  rate_cards: PublicRateCardView[]
  fx_atom_rates?: Record<string, Rational>
  time_window_modifiers: PublicTimeWindowModifierView[]
}

export type MarketplaceModel = {
  id: string
  public_id: string
  display_name: string
  provider_family: string
  capabilities: string[]
  allowed_operations?: string[]
  context_window: number
  max_output_tokens: number
  enabled: boolean
  created_at: string
  available_routes: number
  pricing: MarketplaceModelPricing | null
}

export type MarketplaceModelsResponse = {
  items: MarketplaceModel[]
  currencies?: CurrencyView[]
  display_currency?: string
}

export const marketplaceApi = {
  listModels: (query?: { capability?: string; currency?: string }) =>
    http.get<MarketplaceModelsResponse>('/models', query),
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
