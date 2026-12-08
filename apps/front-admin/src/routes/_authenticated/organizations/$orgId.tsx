import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { OrganizationDetailPage } from '@/features/enterprise/organization-detail-page'

export const Route = createFileRoute('/_authenticated/organizations/$orgId')({
  validateSearch: listSearch('tab'),
  component: OrganizationDetailPage,
})
