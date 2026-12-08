import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PointOrdersPage } from '@/features/points/point-orders-page'

export const Route = createFileRoute('/_authenticated/points/orders/')({
  validateSearch: listSearch('state', 'billing_account_id'),
  component: PointOrdersPage,
})
