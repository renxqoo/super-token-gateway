import { type Operation } from '@gateway/ai/values'
import { http } from './client'
import { segment, type JsonObject } from './shared'

export type ModelPricingRates = {
  input?: string
  output?: string
  cache_read?: string
  cache_write_5m?: string
  cache_write_1h?: string
  reasoning?: string
  image?: string
}

export type FallbackSubsidyPolicy = {
  enabled: boolean
  max_subsidy_per_request_atoms?: string
  max_subsidy_per_hour_atoms?: string
}

export type AdminModel = {
  id: string
  public_id: string
  display_name: string
  provider_family: string
  capabilities: string[]
  allowed_operations?: string[]
  context_window: number
  max_output_tokens: number
  default_rpm_limit?: number | null
  default_tpm_limit?: number | null
  default_max_concurrency?: number | null
  enabled: boolean
  created_at: string
}

export type CreateModelInput = {
  public_id: string
  display_name: string
  provider_family: string
  capabilities?: string[]
  allowed_operations?: Operation[]
  context_window?: number
  max_output_tokens?: number
  default_rpm_limit?: number | null
  default_tpm_limit?: number | null
  default_max_concurrency?: number | null
  enabled?: boolean
}

export type UpdateModelInput = Omit<Partial<CreateModelInput>, 'public_id'>

export type ModelRoute = {
  id: string
  model_id: string
  channel_id: string
  upstream_model_id: string
  operations?: string[]
  request_policy?: JsonObject
  retry_policy?: JsonObject
  fallback_subsidy_policy?: Partial<FallbackSubsidyPolicy>
  priority: number
  weight: number
  enabled: boolean
}

export type CreateModelRouteInput = {
  model_id: string
  channel_id: string
  upstream_model_id: string
  operations?: Operation[]
  request_policy?: JsonObject
  retry_policy?: JsonObject
  fallback_subsidy_policy?: FallbackSubsidyPolicy
  priority?: number
  weight?: number
  enabled?: boolean
}

export type UpdateModelRouteInput = {
  upstream_model_id?: string
  operations?: Operation[]
  request_policy?: JsonObject
  retry_policy?: JsonObject
  fallback_subsidy_policy?: FallbackSubsidyPolicy
  priority?: number
  weight?: number
  enabled?: boolean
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
}
