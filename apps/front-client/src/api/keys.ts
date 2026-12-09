import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'

export type ApiKeyRole = 'ADMIN' | 'BILLING' | 'INVOKER' | 'VIEWER'
export type SpendLimitWindow = 'LIFETIME' | 'DAILY' | 'MONTHLY'

export type ApiKeyRecord = {
  id: string
  billingAccountId: string
  memberId?: string | null
  enterpriseMemberId?: string | null
  member_display_name?: string | null
  member_email?: string | null
  name: string
  keyPrefix: string
  role: ApiKeyRole
  allowedCidrs: string[]
  models: string[]
  operations: string[]
  rpm: number | null
  tpm: number | null
  tags: string[]
  spendLimitAtoms: string | null
  spendLimitWindow: SpendLimitWindow
  enabled: boolean
  expiresAt: string | null
  revokedAt: string | null
  syncStatus: string
  createdAt: string
  updatedAt: string
}

export type ApiKeyWithSecret = ApiKeyRecord & { key: string }

export type ApiKeySpend = {
  id: string
  billing_account_id: string
  currency?: string
  spend_limit_window: SpendLimitWindow
  spend_window_start: string | null
  spent_atoms: string
  spent_decimal: string
  reserved_atoms: string
  reserved_decimal: string
  spend_limit_atoms: string | null
  spend_limit_decimal: string | null
  remaining_atoms: string | null
  remaining_decimal: string | null
} & JsonObject

export type CreateApiKeyInput = {
  name: string
  member_id?: string
  role?: ApiKeyRole
  allowed_cidrs?: string[]
  models?: string[]
  operations?: string[]
  rpm?: number | null
  tpm?: number | null
  tags?: string[]
  expires_at?: string | null
  spend_limit_atoms?: string | null
  spend_limit_window?: SpendLimitWindow
}

export type UpdateApiKeyInput = {
  name?: string
  allowed_cidrs?: string[]
  models?: string[]
  operations?: string[]
  rpm?: number | null
  tpm?: number | null
  tags?: string[]
  enabled?: boolean
  expires_at?: string | null
  spend_limit_atoms?: string | null
  spend_limit_window?: SpendLimitWindow
}

const keyBase = (billingAccountId: string) =>
  `/billing-accounts/${segment(billingAccountId)}/api-keys`

export const keysApi = {
  list: (
    billingAccountId: string,
    query?: Partial<PageQuery> & {
      search?: string
      member_id?: string
      include_revoked?: boolean
    }
  ) => http.get<OffsetPage<ApiKeyRecord>>(keyBase(billingAccountId), query),
  create: (billingAccountId: string, body: CreateApiKeyInput) =>
    http.post<ApiKeyWithSecret>(keyBase(billingAccountId), body),
  update: (billingAccountId: string, keyId: string, body: UpdateApiKeyInput) =>
    http.patch<ApiKeyRecord>(
      `${keyBase(billingAccountId)}/${segment(keyId)}`,
      body
    ),
  revoke: (billingAccountId: string, keyId: string) =>
    http.delete<JsonObject>(`${keyBase(billingAccountId)}/${segment(keyId)}`),
  getSpend: (billingAccountId: string, keyId: string) =>
    http.get<ApiKeySpend>(
      `${keyBase(billingAccountId)}/${segment(keyId)}/spend`
    ),
  resetSpend: (billingAccountId: string, keyId: string) =>
    http.post<JsonObject>(
      `${keyBase(billingAccountId)}/${segment(keyId)}/reset-spend`
    ),
  rotate: (billingAccountId: string, keyId: string) =>
    http.post<ApiKeyWithSecret>(
      `${keyBase(billingAccountId)}/${segment(keyId)}/rotate`
    ),
}
