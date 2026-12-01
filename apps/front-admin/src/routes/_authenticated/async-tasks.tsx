import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { AsyncTasksPage } from '@/features/ledger/async-tasks-page'

export const Route = createFileRoute('/_authenticated/async-tasks')({
  validateSearch: listSearch(
    'billing_account_id',
    'status',
    'refund_eligibility'
  ),
  component: AsyncTasksPage,
})
