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

export type AdminModel = {
  id: string
  public_id: string
  display_name: string
  provider_family: string
  capabilities: string[]
  context_window: number
  max_output_tokens: number
  enabled: boolean
  created_at: string
}

export type CreateModelInput = {
  public_id: string
  display_name: string
  provider_family: string
  capabilities?: string[]
  context_window?: number
  max_output_tokens?: number
  enabled?: boolean
}

export type UpdateModelInput = Omit<Partial<CreateModelInput>, 'public_id'>

export type ModelRoute = {
  id: string
  model_id: string
  channel_id: string
  upstream_model_id: string
  priority: number
  weight: number
  enabled: boolean
}

export type CreateModelRouteInput = {
  model_id: string
  channel_id: string
  upstream_model_id: string
  priority?: number
  weight?: number
  enabled?: boolean
}

export type UpdateModelRouteInput = {
  upstream_model_id?: string
  priority?: number
  weight?: number
  enabled?: boolean
}

export type PricingSource = 'MANUAL' | 'SYNC'
export type PricingSyncProvider = 'openrouter' | 'litellm'
export type PricingSyncDiffStatus =
  'added' | 'updated' | 'unchanged' | 'skipped'

export type PricingCatalogEntry = {
  id: string
  model_id: string
  version: number
  effective_from: string
  supplier_rates_usd: ModelPricingRates
  customer_rates_usd: ModelPricingRates
  customer_rates_points: ModelPricingRates | null
  source: PricingSource
  created_at: string
}

export type CreatePricingEntryInput = {
  model_id: string
  effective_from?: string
  supplier_rates_usd: ModelPricingRates
  customer_rates_usd: ModelPricingRates
  customer_rates_points?: ModelPricingRates | null
  source?: PricingSource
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
  entries: PricingCatalogEntry[]
}

export const catalogApi = {
  listModels: () => http.get<{ items: AdminModel[] }>('/models'),
  createModel: (body: CreateModelInput) =>
    http.post<{ model: AdminModel }>('/models', body),
  updateModel: (modelId: string, body: UpdateModelInput) =>
    http.patch<{ model: AdminModel }>(`/models/${segment(modelId)}`, body),
  deleteModel: (modelId: string) =>
    http.delete<{ deleted: boolean }>(`/models/${segment(modelId)}`),
  listRoutes: (query?: { model_id?: string; channel_id?: string }) =>
    http.get<{ items: ModelRoute[] }>('/routes', query),
  createRoute: (body: CreateModelRouteInput) =>
    http.post<{ route: ModelRoute }>('/routes', body),
  updateRoute: (routeId: string, body: UpdateModelRouteInput) =>
    http.patch<{ route: ModelRoute }>(`/routes/${segment(routeId)}`, body),
  deleteRoute: (routeId: string) =>
    http.delete<{ deleted: boolean }>(`/routes/${segment(routeId)}`),
  listPricing: (query?: { model_id?: string }) =>
    http.get<{ items: PricingCatalogEntry[] }>('/pricing', query),
  createPricing: (body: CreatePricingEntryInput) =>
    http.post<{ pricing: PricingCatalogEntry }>('/pricing', body),
  previewPricingSync: (body: PricingSyncPreviewInput) =>
    http.post<PricingSyncPreviewResponse>('/pricing/sync/preview', body),
  applyPricingSync: (body: PricingSyncApplyInput) =>
    http.post<PricingSyncApplyResponse>('/pricing/sync/apply', body),
}
