import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ReconciliationPage } from '@/features/reconciliation/reconciliation-page'

export const Route = createFileRoute('/_authenticated/finance/reconciliation')({
  validateSearch: listSearch(
    'tab',
    'filter',
    'min_age_days',
    'limit',
    'billing_account_id',
    'account_id',
    'channel_id',
    'request_id',
    'currency',
    'range',
    'from',
    'to'
  ),
  component: ReconciliationPage,
})
