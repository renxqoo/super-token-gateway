import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PointsPage } from '@/features/points/points-page'

export const Route = createFileRoute('/_authenticated/points')({
  validateSearch: listSearch('state', 'billing_account_id'),
  component: PointsPage,
})
