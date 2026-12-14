import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { FinanceLedgerHubPage } from '@/features/ledger/finance-ledger-hub-page'

export const Route = createFileRoute('/_authenticated/finance/ledger')({
  validateSearch: listSearch(
    'tab',
    'billing_account_id',
    'state',
    'status',
    'refund_eligibility',
    'side',
    'kind',
    'entity_id',
    'journal_id',
    'request_id',
    'from',
    'to'
  ),
  component: FinanceLedgerHubPage,
})
