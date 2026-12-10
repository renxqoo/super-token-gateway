import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { BillingAccountsPage } from '@/features/billing/accounts-page'

export const Route = createFileRoute('/_authenticated/billing-accounts/')({
  validateSearch: listSearch(
    'tab',
    'search',
    'currency',
    'enabled',
    'frozen',
    'has_debt'
  ),
  component: BillingAccountsPage,
})
