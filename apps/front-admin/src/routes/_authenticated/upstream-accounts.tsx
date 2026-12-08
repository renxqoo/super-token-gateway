import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { UpstreamAccountsPage } from '@/features/upstream/accounts-page'

export const Route = createFileRoute('/_authenticated/upstream-accounts')({
  validateSearch: listSearch('search', 'state'),
  component: UpstreamAccountsPage,
})
