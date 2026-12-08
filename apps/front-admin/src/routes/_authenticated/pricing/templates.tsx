import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PricingTemplatesPage } from '@/features/pricing/templates-page'

export const Route = createFileRoute('/_authenticated/pricing/templates')({
  validateSearch: listSearch('search', 'side', 'currency'),
  component: PricingTemplatesPage,
})
