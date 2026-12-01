import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ReconciliationPage } from '@/features/reconciliation/reconciliation-page'

export const Route = createFileRoute('/_authenticated/reconciliation')({
  validateSearch: listSearch('limit', 'min_age_days'),
  component: ReconciliationPage,
})
