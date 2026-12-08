import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ReconciliationPage } from '@/features/reconciliation/reconciliation-page'

export const Route = createFileRoute('/_authenticated/finance/reconciliation')({
  validateSearch: listSearch('tab', 'min_age_days', 'limit'),
  component: ReconciliationPage,
})
