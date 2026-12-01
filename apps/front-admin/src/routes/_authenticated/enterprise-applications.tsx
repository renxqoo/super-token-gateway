import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ApplicationsPage } from '@/features/enterprise/applications-page'

export const Route = createFileRoute('/_authenticated/enterprise-applications')(
  {
    validateSearch: listSearch('status'),
    component: ApplicationsPage,
  }
)
