import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { OrganizationsHubPage } from '@/features/enterprise/organizations-hub-page'

export const Route = createFileRoute('/_authenticated/organizations/')({
  validateSearch: listSearch(
    'tab',
    'orgId',
    'id',
    'status',
    'billing_account_id',
    'state'
  ),
  component: OrganizationsHubPage,
})
