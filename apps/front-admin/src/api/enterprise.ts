import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'

export type EnterpriseApplication = {
  id: string
  applicant_id: string
  applicant_email?: string | null
  applicant_display_name?: string | null
  name: string
  billing_currency: string
  purpose: string
  origin: 'CLIENT' | 'PLATFORM'
  status: 'PENDING' | 'OPENING' | 'OPEN' | 'REJECTED' | 'WITHDRAWN'
  organization_id: string | null
  billing_account_id: string | null
  decision_reason: string | null
  created_at: string
  decided_at: string | null
}

export type EnterpriseOpening = JsonObject & {
  id: string
  status: string
  owner_email?: string
}

type OpeningInput = {
  id: string
  name: string
  billing_currency: string
  purpose: string
} & (
  | { owner_user_id: string }
  | { owner_email: string; owner_display_name: string }
)

export type EnterpriseMigration = {
  org_id: string
  operation_id: string
  billing_account_id: string
  actor_id: string
  reason: string
  created_at: string
  pending_members: number
  pending_keys: number
  status: 'SYNCING' | 'READY'
}

export const enterpriseApi = {
  listApplications: (query: PageQuery & { status?: string }) =>
    http.get<OffsetPage<EnterpriseApplication>>(
      '/enterprise-applications',
      query
    ),
  decideApplication: (
    id: string,
    body: {
      operation_id: string
      decision: 'APPROVE' | 'REJECT'
      reason: string
    }
  ) =>
    http.post<EnterpriseApplication>(
      `/enterprise-applications/${segment(id)}/decision`,
      body
    ),
  createOpening: (body: OpeningInput) =>
    http.post<EnterpriseOpening>('/enterprise-openings', body),
  getOpening: (id: string) =>
    http.get<EnterpriseOpening>(`/enterprise-openings/${segment(id)}`),
  getMigration: (orgId: string) =>
    http.get<EnterpriseMigration>(`/enterprise-migrations/${segment(orgId)}`),
  startMigration: (
    orgId: string,
    body: { operation_id: string; reason: string }
  ) =>
    http.post<EnterpriseMigration>(
      `/enterprise-migrations/${segment(orgId)}`,
      body
    ),
  updateOrganization: (
    orgId: string,
    body: { status: 'ACTIVE' | 'SUSPENDED' }
  ) => http.patch<JsonObject>(`/orgs/${segment(orgId)}`, body),
  getOrganizationSync: () =>
    http.get<{ pending: number }>('/sync/organizations'),
  getCatalogSync: () =>
    http.get<{
      stale: boolean
      local: { channels: number; routes: number }
      counts: { channels: number; routes: number } | null
    }>('/sync/catalog'),
}
