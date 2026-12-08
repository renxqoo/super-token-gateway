import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PointSalesPage } from '@/features/points/point-sales-page'

export const Route = createFileRoute('/_authenticated/points/sales')({
  validateSearch: listSearch('from', 'to', 'metric', 'currency', 'digits'),
  component: PointSalesPage,
})
