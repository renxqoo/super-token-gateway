import { http } from './client'
import { type ClientRateLimitOverride } from './orgs'
import { segment } from './shared'

export type SpendLimitWindow = 'DAILY' | 'MONTHLY' | 'LIFETIME'

export type ApiKeyRecord = {
  id: string
  organization_id: string
  created_by_user_id: string | null
  member_user_id?: string | null
  name: string
  key_prefix: string
  allowed_models: string[] | null
  allowed_ip_cidrs?: string[]
  tags?: string[]
  rpm_limit: number | null
  tpm_limit: number | null
  max_concurrency: number | null
  spend_limit_atoms: string | null
  spend_limit_window: SpendLimitWindow | null
  current_spend_atoms?: string
  total_spend_atoms?: string
  current_spend_window_key?: string | null
  enabled: boolean
  disabled_by_admin?: boolean
  revoked_at?: string | null
  expires_at: string | null
  last_used_at: string | null
  created_at: string
}

export type CreateApiKeyInput = {
  name: string
  member_user_id?: string | null
  allowed_models?: string[] | null
  allowed_ip_cidrs?: string[]
  tags?: string[]
  rpm_limit?: number | null
  tpm_limit?: number | null
  max_concurrency?: number | null
  spend_limit_atoms?: string | null
  spend_limit_window?: SpendLimitWindow | null
  expires_at?: string | null
}

export type UpdateApiKeyInput = {
  name?: string
  member_user_id?: string | null
  allowed_models?: string[] | null
  allowed_ip_cidrs?: string[]
  tags?: string[]
  rpm_limit?: number | null
  tpm_limit?: number | null
  max_concurrency?: number | null
  spend_limit_atoms?: string | null
  spend_limit_window?: SpendLimitWindow | null
  enabled?: boolean
  expires_at?: string | null
}

export type CreateApiKeyResponse = {
  api_key: ApiKeyRecord
  secret_key: string
}

export type UpsertKeyModelLimitInput = {
  rpm_limit?: number | null
  tpm_limit?: number | null
  max_concurrency?: number | null
}

const keyBase = (orgId: string) => `/orgs/${segment(orgId)}/api-keys`

export const keysApi = {
  list: (orgId: string) => http.get<{ items: ApiKeyRecord[] }>(keyBase(orgId)),
  create: (orgId: string, body: CreateApiKeyInput) =>
    http.post<CreateApiKeyResponse>(keyBase(orgId), body),
  update: (orgId: string, keyId: string, body: UpdateApiKeyInput) =>
    http.patch<{ api_key: ApiKeyRecord }>(
      `${keyBase(orgId)}/${segment(keyId)}`,
      body
    ),
  revoke: (orgId: string, keyId: string) =>
    http.delete<{ revoked: boolean; api_key: ApiKeyRecord }>(
      `${keyBase(orgId)}/${segment(keyId)}`
    ),
  upsertModelLimit: (
    orgId: string,
    keyId: string,
    modelId: string,
    body?: UpsertKeyModelLimitInput
  ) =>
    http.put<{ override: ClientRateLimitOverride }>(
      `${keyBase(orgId)}/${segment(keyId)}/model-limits/${segment(modelId)}`,
      body && typeof body === 'object' ? body : {}
    ),
  deleteModelLimit: (orgId: string, keyId: string, modelId: string) =>
    http.delete<{ deleted: boolean }>(
      `${keyBase(orgId)}/${segment(keyId)}/model-limits/${segment(modelId)}`
    ),
}
