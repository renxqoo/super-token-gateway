import { http } from './client'
import { type OffsetPage, type PageQuery } from './pagination'
import { segment, type JsonObject } from './shared'

export type EnterpriseApplication = {
  id: string
  applicant_id: string
  name: string
  billing_currency: string
  purpose: string
  origin: 'CLIENT' | 'PLATFORM'
  status: string
  organization_id: string | null
  billing_account_id: string | null
  decision_reason: string | null
  created_at: string
  decided_at: string | null
}

export type MemberAllocation = {
  id: string
  member_id: string
  currency?: string
  amount_atoms?: string
  granted_atoms?: string
  available_atoms: string
  reserved_atoms: string
  spent_atoms: string
  revoked_atoms: string
  expired_atoms: string
  expires_at: string | null
  created_at: string
  status?: string
  state?: string
}

export type AllocationReceipt = {
  operation_id: string
  status: 'APPLIED' | 'PENDING_CONFIRMATION'
  allocation?: MemberAllocation
} & JsonObject

export const enterpriseApi = {
  listApplications: (query?: Partial<PageQuery>) =>
    http.get<OffsetPage<EnterpriseApplication>>(
      '/enterprise-applications',
      query
    ),
  getApplication: (id: string) =>
    http.get<EnterpriseApplication>(`/enterprise-applications/${segment(id)}`),
  createApplication: (body: {
    id: string
    name: string
    billing_currency: string
    purpose: string
  }) => http.post<EnterpriseApplication>('/enterprise-applications', body),
  withdrawApplication: (id: string) =>
    http.post<EnterpriseApplication>(
      `/enterprise-applications/${segment(id)}/withdraw`
    ),
  listAllocations: (
    billingAccountId: string,
    query?: Partial<PageQuery> & { member_id?: string }
  ) =>
    http.get<OffsetPage<MemberAllocation> & { currency?: string }>(
      `/billing-accounts/${segment(billingAccountId)}/member-allocations`,
      query
    ),
  getAllocationOperation: (billingAccountId: string, operationId: string) =>
    http.get<JsonObject>(
      `/billing-accounts/${segment(billingAccountId)}/member-allocation-operations/${segment(operationId)}`
    ),
  grantAllocation: (
    billingAccountId: string,
    body: {
      operation_id: string
      member_id: string
      amount_atoms: string
      expires_at: string | null
      reason: string
    }
  ) =>
    http.post<AllocationReceipt>(
      `/billing-accounts/${segment(billingAccountId)}/member-allocations`,
      body
    ),
  revokeAllocation: (
    billingAccountId: string,
    allocationId: string,
    body: { operation_id: string; reason: string }
  ) =>
    http.post<AllocationReceipt>(
      `/billing-accounts/${segment(billingAccountId)}/member-allocations/${segment(allocationId)}/revoke`,
      body
    ),
}
