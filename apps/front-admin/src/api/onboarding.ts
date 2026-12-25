import { type Operation } from '@gateway/ai/values'
import { type AdminModel, type ModelRoute } from './catalog'
import { http } from './client'
import { segment } from './shared'

export type DiscoveredChannelModel = {
  upstream_model_id: string
  suggested_public_id: string
  display_name: string
  provider_family: string
  capabilities: string[]
  context_window: number
  max_output_tokens: number
  already_exists: boolean
  route_exists: boolean
}

export type DiscoverModelsResponse = {
  channel_id: string
  total: number
  models: DiscoveredChannelModel[]
}

export type OnboardingItemInput = {
  upstream_model_id: string
  public_id?: string
  display_name?: string
  provider_family?: string
  capabilities?: string[]
  allowed_operations?: Operation[]
  context_window?: number
  max_output_tokens?: number
  priority?: number
  weight?: number
  operations?: Operation[]
}

export type OnboardingPreviewItem = {
  upstream_model_id: string
  public_id: string
  suggested_public_id: string
  display_name: string
  provider_family: string
  capabilities: string[]
  allowed_operations: Operation[]
  context_window: number
  max_output_tokens: number
  priority: number
  weight: number
  operations: Operation[]
  model_exists: boolean
  route_exists: boolean
  existing_model_id: string | null
  already_exists: boolean
}

export type OnboardingPreviewResponse = {
  channel_id: string
  existing: number
  to_create: number
  summary: {
    total: number
    existing_models: number
    to_create_models: number
    existing_routes: number
    to_create_routes: number
  }
  items: OnboardingPreviewItem[]
}

export type OnboardingApplyResponse = {
  channel_id: string
  created_models: number
  created_routes: number
  skipped_models: number
  skipped_routes: number
  skipped_existing: number
  models: AdminModel[]
  routes: ModelRoute[]
}

export const onboardingApi = {
  discoverModels: (channelId: string, body?: { channel_key_id?: string }) =>
    http.post<DiscoverModelsResponse>(
      `/channels/${segment(channelId)}/discover-models`,
      body && typeof body === 'object' ? body : {}
    ),
  previewOnboarding: (body: {
    channel_id: string
    discover?: boolean
    channel_key_id?: string
    upstream_model_ids?: string[]
    items?: OnboardingItemInput[]
  }) =>
    http.post<OnboardingPreviewResponse>('/models/onboarding/preview', body),
  applyOnboarding: (body: {
    channel_id: string
    items: OnboardingItemInput[]
  }) => http.post<OnboardingApplyResponse>('/models/onboarding/apply', body),
}
