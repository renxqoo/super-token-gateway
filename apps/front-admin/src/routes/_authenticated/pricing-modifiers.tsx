import { createFileRoute } from '@tanstack/react-router'
import { PricingModifiersPage } from '@/features/pricing/modifiers-page'

export const Route = createFileRoute('/_authenticated/pricing-modifiers')({
  component: PricingModifiersPage,
})
