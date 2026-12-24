import {
  type AttrValue,
  type Dimension,
  type Operation,
  type Usage,
} from '@gateway/ai/values'
import {
  type ExecutionMode,
  type FormulaCustomExtractor,
  type FormulaDisplaySummary,
  type FormulaPreviewResult,
  type FormulaSpec,
  type ModifierKind,
  type ModifierLayer,
  type PricingSide,
  type PricingSpec,
  type Rational,
  type StackingPolicy,
  type TimeWindow,
} from '@gateway/kernel'
import { type ModelPricingRates } from './catalog'
import { http } from './client'
import { segment } from './shared'

export type PricingSource = 'MANUAL' | 'SYNC'
export type PriceVersionLifecycleStatus =
  'ACTIVE' | 'SCHEDULED' | 'SUPERSEDED' | 'RETIRED' | 'CANCELLED'
export type PricingBasis =
  'PROVIDER_USAGE' | 'INPUT_CHARACTERS' | 'REQUEST_COMPLETION'
export type PricingOperation = Operation | '*'
export type OrgPricingOverrideKind = 'EXACT_PRICE' | 'MULTIPLIER'
export type PricingSyncProvider = 'openrouter' | 'litellm'
export type PricingSyncDiffStatus =
  'added' | 'updated' | 'unchanged' | 'skipped'

export type PriceVersionView = {
  id: string
  model_id: string | null
  operation: PricingOperation
  side: PricingSide
  currency: string
  basis: PricingBasis
  rates: Partial<Record<Dimension, Rational>>
  ceilings: Partial<Record<Dimension, string>>
  pricing_spec: PricingSpec
  version: number
  effective_from: string
  effective_to?: string | null
  cancelled_at?: string | null
  lifecycle_status?: PriceVersionLifecycleStatus
  source: PricingSource
  source_digest: string
  created_at: string
}

export type CreatePriceVersionInput = {
  model_id?: string | null
  operation?: PricingOperation
  side: PricingSide
  currency: string
  basis?: PricingBasis
  rates?: Partial<Record<Dimension, Rational>>
  ceilings?: Partial<Record<Dimension, string>>
  pricing_spec?: PricingSpec
  effective_from?: string
  source?: PricingSource
  allow_negative_margin?: boolean
  confirm_negative_margin?: boolean
}

export type PriceVersionsQuery = {
  model_id?: string
  operation?: PricingOperation
  side?: PricingSide
  currency?: string
  latest_only?: boolean
  include_scheduled?: boolean
  lifecycle_status?: PriceVersionLifecycleStatus
  include_override_cards?: boolean
  limit?: number
}

export type CancelPriceVersionInput = {
  reason?: string
}

export type RetirePriceVersionInput = {
  effective_to?: string | null
  reason?: string
}

export type RevisePriceVersionInput = Partial<CreatePriceVersionInput> & {
  reason?: string
}

export type PricingModifierMatch = {
  side?: PricingSide
  currency?: string
  model?: string
  operation?: PricingOperation
  execution_mode?: ExecutionMode
  service_tier?: string
  region?: string
  organization_id?: string
  billing_account_id?: string
  customer_group_id?: string
  channel_id?: string
  upstream_account_id?: string
  attrs?: Record<string, AttrValue>
}

export type PricingModifierView = {
  id: string
  name: string
  layer: ModifierLayer
  kind: ModifierKind
  stacking: StackingPolicy
  priority: number
  enabled: boolean
  effective_from: string | null
  effective_to: string | null
  time_windows: TimeWindow[]
  match: PricingModifierMatch
  multiplier_numerator: string | null
  multiplier_denominator: string | null
  rate_card_price_version_id: string | null
  created_at: string
  updated_at: string
}

export type CreatePricingModifierInput = {
  name: string
  layer: ModifierLayer
  kind: ModifierKind
  stacking: StackingPolicy
  priority?: number
  enabled?: boolean
  effective_from?: string | null
  effective_to?: string | null
  time_windows?: TimeWindow[]
  match?: PricingModifierMatch
  multiplier_numerator?: string | null
  multiplier_denominator?: string | null
  rate_card_price_version_id?: string | null
}

export type UpdatePricingModifierInput = {
  name?: string
  priority?: number
  enabled?: boolean
  stacking?: StackingPolicy
  effective_from?: string | null
  effective_to?: string | null
  time_windows?: TimeWindow[]
  match?: PricingModifierMatch
  multiplier_numerator?: string | null
  multiplier_denominator?: string | null
  rate_card_price_version_id?: string | null
}

export type PricingModifiersQuery = {
  layer?: ModifierLayer
  kind?: ModifierKind
  enabled?: boolean
  limit?: number
}

export type OrgPricingOverrideView = {
  id: string
  organization_id: string
  model_id: string | null
  operation: PricingOperation
  override_kind: OrgPricingOverrideKind
  price_version_id: string | null
  multiplier_numerator: string | null
  multiplier_denominator: string | null
  enabled: boolean
  created_at: string
  updated_at: string
}

export type CreateOrgPricingOverrideInput = {
  organization_id: string
  model_id?: string | null
  operation?: PricingOperation
  override_kind: OrgPricingOverrideKind
  price_version_id?: string | null
  multiplier_numerator?: string | null
  multiplier_denominator?: string | null
  enabled?: boolean
}

export type UpdateOrgPricingOverrideInput = {
  price_version_id?: string | null
  multiplier_numerator?: string | null
  multiplier_denominator?: string | null
  enabled?: boolean
}

export type OrgPricingOverridesQuery = {
  organization_id?: string
  model_id?: string
  enabled?: boolean
  limit?: number
}

export type SimulatePricingInput = {
  model: string
  operation: Operation
  currency: string
  organization_id?: string
  customer_group_id?: string
  route_id?: string
  channel_id?: string
  rated_at?: string
  execution_mode?: ExecutionMode
  service_tier?: string
  region?: string
  attrs?: Record<string, AttrValue>
  usage?: Usage
  input_characters?: string
  output_bound?: number
  estimated_input_tokens?: number
  images?: number
  pages?: number
  search_units?: number
  duration_seconds?: {
    audio_seconds?: string
    video_seconds?: string
  }
  request_metrics?: Record<string, string>
  custom_metrics?: Record<string, string>
  margin_policy?: {
    allow_negative_margin?: boolean
    min_margin_bps?: number
    max_loss_atoms?: string
  }
}

export type PreviewFormulaProbeInput = {
  label: string
  usage?: Partial<Record<Dimension | 'reasoning_tokens', string>>
  estimated_input_tokens?: number
  output_bound?: number
  input_characters?: string
  images?: number
  video_seconds?: string
  audio_seconds?: string
  attrs?: Record<string, AttrValue>
  request_metrics?: Record<string, string>
  custom_metrics?: Record<string, string>
}

export type PreviewFormulaInput = {
  model_id?: string | null
  operation?: PricingOperation
  side: PricingSide
  currency: string
  formula: FormulaSpec
  ceilings?: Partial<Record<Dimension, string>>
  probes?: PreviewFormulaProbeInput[]
}

export type {
  FormulaCustomExtractor,
  FormulaDisplaySummary,
  FormulaPreviewResult,
  FormulaSpec,
}

export type AppliedModifierView = {
  id: string
  name?: string
  layer: ModifierLayer
  kind: ModifierKind
  stacking: StackingPolicy
  multiplier?: Rational
  rate_card_id?: string
}

export type SimulatedCostComponent = {
  dimension: Dimension | 'reasoning_tokens' | (string & {})
  curve: 'FLAT' | 'CLIFF' | 'PROGRESSIVE' | 'REASONING' | 'FORMULA'
  raw_quantity: string
  quantized_quantity: string
  numerator: string
  denominator: string
}

export type SimulatedSideResult = {
  currency: string
  base_currency: string
  rate_card_id: string
  matched_matrix_index: number | null
  matched_cliff_tier_index: number | null
  fx_version_id: string | null
  fx_rate: Rational | null
  atom_fx_rate: Rational | null
  combined_multiplier: Rational
  applied_modifiers: AppliedModifierView[]
  components: SimulatedCostComponent[]
  raw_atoms: string
  clamped_by: 'MIN_CHARGE' | 'MAX_CHARGE' | null
  total_atoms: string
  reservation_atoms?: string
}

export type MarginEvaluationView = {
  comparable: boolean
  customer_currency: string
  supplier_currency: string
  customer_atoms: string
  supplier_atoms: string
  normalized_supplier_atoms: string | null
  supplier_cost_in_customer_currency_atoms?: string | null
  supplier_fx_applied?: boolean
  supplier_fx_rate?: Rational | string | null
  supplier_usd_atoms?: string | null
  gross_margin_atoms: string | null
  margin_bps: string | null
  is_negative_margin: boolean | null
  allowed: boolean
  reason: string | null
}

export type SimulatePricingResponse = {
  rated_at: string
  customer: SimulatedSideResult
  supplier: SimulatedSideResult | null
  margin: MarginEvaluationView | null
}

export type PricingSyncPreviewInput = {
  source: PricingSyncProvider
  catalog_url?: string
  markup_bps: number
  model_ids?: string[]
}

export type PricingSyncDiffItem = {
  public_id: string
  model_id: string | null
  status: PricingSyncDiffStatus
  reason?: string
  current_supplier_rates_usd: ModelPricingRates | null
  proposed_supplier_rates_usd: ModelPricingRates | null
  proposed_customer_rates_usd: ModelPricingRates | null
  context_window?: number
  max_output_tokens?: number
}

export type PricingSyncPreviewResponse = {
  source: PricingSyncProvider
  fetched_at: string
  summary: {
    added: number
    updated: number
    unchanged: number
    skipped: number
  }
  items: PricingSyncDiffItem[]
}

export type PricingSyncApplyInput = {
  source: PricingSyncProvider
  effective_from?: string
  markup_bps: number
  entries: {
    model_id: string
    supplier_rates_usd: ModelPricingRates
    customer_rates_usd: ModelPricingRates
    customer_rates_points?: ModelPricingRates | null
  }[]
}

export type PricingSyncApplyResponse = {
  applied_count: number
  entries: PriceVersionView[]
  price_versions?: PriceVersionView[]
}

export const pricingApi = {
  listPriceVersions: (query?: PriceVersionsQuery) =>
    http.get<{ items: PriceVersionView[] }>('/pricing/versions', query),
  createPriceVersion: (body: CreatePriceVersionInput) =>
    http.post<{ price_version: PriceVersionView }>('/pricing/versions', body),
  cancelPriceVersion: (versionId: string, body?: CancelPriceVersionInput) =>
    http.post<{ price_version: PriceVersionView }>(
      `/pricing/versions/${segment(versionId)}/cancel`,
      body ?? {}
    ),
  revisePriceVersion: (versionId: string, body: RevisePriceVersionInput) =>
    http.post<{
      cancelled_version: PriceVersionView
      price_version: PriceVersionView
    }>(`/pricing/versions/${segment(versionId)}/revise`, body),
  retirePriceVersion: (versionId: string, body?: RetirePriceVersionInput) =>
    http.post<{ price_version: PriceVersionView }>(
      `/pricing/versions/${segment(versionId)}/retire`,
      body ?? {}
    ),
  listModifiers: (query?: PricingModifiersQuery) =>
    http.get<{ items: PricingModifierView[] }>('/pricing/modifiers', query),
  createModifier: (body: CreatePricingModifierInput) =>
    http.post<{ modifier: PricingModifierView }>('/pricing/modifiers', body),
  updateModifier: (modifierId: string, body: UpdatePricingModifierInput) =>
    http.patch<{ modifier: PricingModifierView }>(
      `/pricing/modifiers/${segment(modifierId)}`,
      body
    ),
  deleteModifier: (modifierId: string) =>
    http.delete<{ deleted: boolean }>(
      `/pricing/modifiers/${segment(modifierId)}`
    ),
  listOverrides: (query?: OrgPricingOverridesQuery) =>
    http.get<{ items: OrgPricingOverrideView[] }>('/pricing/overrides', query),
  createOverride: (body: CreateOrgPricingOverrideInput) =>
    http.post<{ override: OrgPricingOverrideView }>('/pricing/overrides', body),
  updateOverride: (overrideId: string, body: UpdateOrgPricingOverrideInput) =>
    http.patch<{ override: OrgPricingOverrideView }>(
      `/pricing/overrides/${segment(overrideId)}`,
      body
    ),
  deleteOverride: (overrideId: string) =>
    http.delete<{ deleted: boolean }>(
      `/pricing/overrides/${segment(overrideId)}`
    ),
  simulatePricing: (body: SimulatePricingInput) =>
    http.post<SimulatePricingResponse>('/pricing/simulate', body),
  previewFormula: (body: PreviewFormulaInput) =>
    http.post<FormulaPreviewResult>('/pricing/formula/preview', body),
  previewPricingSync: (body: PricingSyncPreviewInput) =>
    http.post<PricingSyncPreviewResponse>('/pricing/sync/preview', body),
  applyPricingSync: (body: PricingSyncApplyInput) =>
    http.post<PricingSyncApplyResponse>('/pricing/sync/apply', body),
}
