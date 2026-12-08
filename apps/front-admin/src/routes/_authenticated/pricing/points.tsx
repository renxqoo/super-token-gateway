import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PointProductsPage } from '@/features/points/point-products-page'

export const Route = createFileRoute('/_authenticated/pricing/points')({
  validateSearch: listSearch('tab'),
  component: PointProductsPage,
})
