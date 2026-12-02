import { createFileRoute } from '@tanstack/react-router'
import { FxRatesPage } from '@/features/pricing/fx-rates-page'

export const Route = createFileRoute('/_authenticated/fx-rates')({
  component: FxRatesPage,
})
