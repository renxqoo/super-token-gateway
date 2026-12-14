import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { TransfersPage } from '@/features/transfers/transfers-page'

export const Route = createFileRoute('/_authenticated/finance/transfers')({
  validateSearch: listSearch('reference'),
  component: TransfersPage,
})
