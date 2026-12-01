import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { HoldsPage } from '@/features/ledger/holds-page'

export const Route = createFileRoute('/_authenticated/holds')({
  validateSearch: listSearch('state', 'billing_account_id'),
  component: HoldsPage,
})
