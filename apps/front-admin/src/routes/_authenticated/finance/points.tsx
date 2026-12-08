import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { FinancePointsHubPage } from '@/features/points/finance-points-hub-page'

export const Route = createFileRoute('/_authenticated/finance/points')({
  validateSearch: listSearch(
    'tab',
    'state',
    'billing_account_id',
    'search',
    'from',
    'to',
    'metric',
    'currency',
    'digits'
  ),
  component: FinancePointsHubPage,
})
