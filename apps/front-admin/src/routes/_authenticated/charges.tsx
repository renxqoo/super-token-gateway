import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ChargesPage } from '@/features/ledger/charges-page'

export const Route = createFileRoute('/_authenticated/charges')({
  validateSearch: listSearch(
    'billing_account_id',
    'api_key_id',
    'outcome',
    'from',
    'to'
  ),
  component: ChargesPage,
})
