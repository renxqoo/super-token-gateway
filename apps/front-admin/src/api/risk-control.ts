import { http } from './client'
import { type AdminOrg } from './ops'
import { segment } from './shared'

export type RateLimitOverrideScope = 'ORG' | 'API_KEY'

export type AdminRateLimitOverride = {
  id: string
  scope_type: RateLimitOverrideScope
  scope_id: string
  organization_id: string
  api_key_id: string | null
  model_id: string
  model_public_id?: string
  organization_name?: string | null
  api_key_name?: string | null
  api_key_prefix?: string | null
  rpm_limit: number | null
  tpm_limit: number | null
  max_concurrency: number | null
  created_at: string
  updated_at: string
}

export type UpsertRateLimitOverrideInput = {
  scope_type: RateLimitOverrideScope
  scope_id: string
  model_id: string
  rpm_limit?: number | null
  tpm_limit?: number | null
  max_concurrency?: number | null
}

export type UnlockOrgIpAllowlistInput = {
  clear_cidrs?: boolean
  reason?: string
}

export const riskControlApi = {
  unlockOrgIpAllowlist: (orgId: string, body?: UnlockOrgIpAllowlistInput) =>
    http.post<{
      unlocked: boolean
      organization: Omit<
        AdminOrg,
        'cash_atoms' | 'balance_version' | 'frozen_debt'
      >
    }>(
      `/orgs/${segment(orgId)}/ip-allowlist/unlock`,
      body && typeof body === 'object' ? body : {}
    ),
  listRateLimitOverrides: (query?: {
    organization_id?: string
    api_key_id?: string
    model_id?: string
    scope_type?: RateLimitOverrideScope
  }) =>
    http.get<{ items: AdminRateLimitOverride[] }>(
      '/rate-limit-overrides',
      query && typeof query === 'object' ? query : undefined
    ),
  upsertRateLimitOverride: (body?: UpsertRateLimitOverrideInput) =>
    http.put<{ override: AdminRateLimitOverride }>(
      '/rate-limit-overrides',
      body && typeof body === 'object' ? body : {}
    ),
  deleteRateLimitOverride: (overrideId: string) =>
    http.delete<{ deleted: boolean }>(
      `/rate-limit-overrides/${segment(overrideId)}`
    ),
}
