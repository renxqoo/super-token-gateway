import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PricingRulesHubPage } from '@/features/pricing/pricing-rules-hub-page'

export const Route = createFileRoute('/_authenticated/pricing/rules')({
  validateSearch: listSearch(
    'tab',
    'billing_account_id',
    'search',
    'side',
    'currency'
  ),
  component: PricingRulesHubPage,
})
