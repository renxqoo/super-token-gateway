import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { FinanceFlowsHubPage } from '@/features/ledger/finance-flows-hub-page'

export const Route = createFileRoute('/_authenticated/finance/flows')({
  validateSearch: listSearch(
    'tab',
    'billing_account_id',
    'request_id',
    'api_key_id',
    'outcome',
    'entity_id',
    'account_id',
    'side',
    'currency',
    'kind',
    'from',
    'to'
  ),
  component: FinanceFlowsHubPage,
})
