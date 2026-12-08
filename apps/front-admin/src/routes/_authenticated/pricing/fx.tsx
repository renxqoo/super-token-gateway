import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PricingFxHubPage } from '@/features/pricing/pricing-fx-hub-page'

export const Route = createFileRoute('/_authenticated/pricing/fx')({
  validateSearch: listSearch('tab'),
  component: PricingFxHubPage,
})
