import { createFileRoute } from '@tanstack/react-router'
import { EnterpriseApplicationsPage } from '@/features/enterprise-applications/enterprise-applications-page'

export const Route = createFileRoute('/_authenticated/enterprise-applications')(
  {
    component: EnterpriseApplicationsPage,
  }
)
