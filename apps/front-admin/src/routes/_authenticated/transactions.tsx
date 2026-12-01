import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { TransactionsPage } from '@/features/ledger/transactions-page'

export const Route = createFileRoute('/_authenticated/transactions')({
  validateSearch: listSearch(
    'side',
    'kind',
    'billing_account_id',
    'account_id',
    'entity_id',
    'currency',
    'from',
    'to'
  ),
  component: TransactionsPage,
})
