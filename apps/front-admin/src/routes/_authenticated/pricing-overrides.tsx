import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PricingOverridesPage } from '@/features/pricing/overrides-page'

export const Route = createFileRoute('/_authenticated/pricing-overrides')({
  validateSearch: listSearch('billing_account_id'),
  component: PricingOverridesPage,
})
