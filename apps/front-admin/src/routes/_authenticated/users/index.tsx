import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { UsersHubPage } from '@/features/users/users-hub-page'

export const Route = createFileRoute('/_authenticated/users/')({
  validateSearch: listSearch('tab', 'search', 'is_platform_admin', 'status'),
  component: UsersHubPage,
})
