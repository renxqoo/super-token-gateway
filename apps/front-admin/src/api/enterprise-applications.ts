import { type SettlementCurrency } from '@gateway/kernel'
import { type AdminUser } from '@/stores/auth-store'
import { http } from './client'
import { type AdminOrg } from './ops'
import { segment, type KeysetCursor } from './shared'

export type EnterpriseOnboardingMode = 'APPROVAL' | 'AUTO' | 'ADMIN_ONLY'

export type EnterpriseApplicationStatus =
  'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export type AdminEnterpriseApplication = {
  id: string
  applicant_user_id: string
  applicant_email?: string
  applicant_name?: string
  company_name: string
  slug: string | null
  settlement_currency: SettlementCurrency
  legal_name: string
  tax_id: string | null
  billing_email: string | null
  contact_name: string | null
  contact_phone: string | null
  expected_monthly_spend_note: string | null
  status: EnterpriseApplicationStatus
  reviewed_by_user_id: string | null
  reviewed_by_email?: string | null
  reviewed_at: string | null
  review_note: string | null
  created_organization_id: string | null
  created_organization_name?: string | null
  created_at: string
  updated_at: string
}

export type ApproveEnterpriseApplicationInput = {
  settlement_currency?: SettlementCurrency
  customer_group_id?: string | null
  min_balance_atoms?: string
  max_concurrency?: number
  rpm_limit?: number | null
  tpm_limit?: number | null
  initial_grant_atoms?: string
  grant_expires_at?: string | null
  review_note?: string | null
}

export type CreatePlatformAdminInput = {
  email: string
  password: string
  name: string
}

export const enterpriseApplicationsApi = {
  list: (query?: {
    status?: EnterpriseApplicationStatus
    q?: string
    limit?: number
    before_created_at?: string
    before_id?: string
  }) =>
    http.get<{
      items: AdminEnterpriseApplication[]
      next_cursor: KeysetCursor | null
      total: number
      pending_count: number
    }>(
      '/enterprise-applications',
      query && typeof query === 'object' ? query : undefined
    ),
  approve: (applicationId: string, body?: ApproveEnterpriseApplicationInput) =>
    http.post<{
      application: AdminEnterpriseApplication
      organization: Omit<
        AdminOrg,
        'cash_atoms' | 'balance_version' | 'frozen_debt'
      >
      grant: {
        grant_id: string | null
        amount_atoms: string
        currency: string
      } | null
    }>(
      `/enterprise-applications/${segment(applicationId)}/approve`,
      body && typeof body === 'object' ? body : {}
    ),
  reject: (applicationId: string, body: { review_note: string }) =>
    http.post<{ application: AdminEnterpriseApplication }>(
      `/enterprise-applications/${segment(applicationId)}/reject`,
      body && typeof body === 'object' ? body : { review_note: '' }
    ),
  createPlatformAdmin: (body: CreatePlatformAdminInput) =>
    http.post<{ user: AdminUser }>(
      '/platform-admins',
      body && typeof body === 'object' ? body : {}
    ),
}
