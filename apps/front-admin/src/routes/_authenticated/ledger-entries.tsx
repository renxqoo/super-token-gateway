import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { LedgerEntriesPage } from '@/features/ledger/ledger-entries-page'

export const Route = createFileRoute('/_authenticated/ledger-entries')({
  validateSearch: listSearch(
    'side',
    'entity_id',
    'request_id',
    'kind',
    'from',
    'to'
  ),
  component: LedgerEntriesPage,
})
