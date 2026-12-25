import { type SettlementCurrency } from '@gateway/kernel'
import { http } from './client'
import { type EnterpriseOnboardingMode, type Organization } from './orgs'
import { segment } from './shared'

export type EnterpriseApplicationStatus =
  'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'

export type ClientEnterpriseApplication = {
  id: string
  applicant_user_id: string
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
  reviewed_at: string | null
  review_note: string | null
  created_organization_id: string | null
  created_organization_name?: string | null
  created_at: string
  updated_at: string
}

export type SubmitEnterpriseApplicationInput = {
  company_name: string
  slug?: string
  settlement_currency: SettlementCurrency
  legal_name?: string
  tax_id?: string | null
  billing_email?: string | null
  contact_name?: string | null
  contact_phone?: string | null
  expected_monthly_spend_note?: string | null
}

export const enterpriseApplicationsApi = {
  list: () =>
    http.get<{
      enterprise_onboarding_mode: EnterpriseOnboardingMode
      items: ClientEnterpriseApplication[]
    }>('/enterprise-applications'),
  submit: (body: SubmitEnterpriseApplicationInput) =>
    http.post<{
      application: ClientEnterpriseApplication
      organization: Organization | null
    }>(
      '/enterprise-applications',
      body && typeof body === 'object' ? body : {}
    ),
  cancel: (applicationId: string) =>
    http.post<{ application: ClientEnterpriseApplication }>(
      `/enterprise-applications/${segment(applicationId)}/cancel`,
      {}
    ),
}
