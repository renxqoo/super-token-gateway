import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PointOrderPage } from '@/features/points/point-order-page'

export const Route = createFileRoute('/_authenticated/points/orders/$orderId')({
  validateSearch: listSearch(
    'state',
    'billing_account_id',
    'search',
    'source',
    'from',
    'to',
    'metric',
    'currency',
    'digits'
  ),
  component: PointOrderPage,
})
