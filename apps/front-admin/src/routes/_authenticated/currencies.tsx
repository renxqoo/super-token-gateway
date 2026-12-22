import { createFileRoute } from '@tanstack/react-router'
import { CurrenciesPage } from '@/features/currencies/currencies-page'

export const Route = createFileRoute('/_authenticated/currencies')({
  component: CurrenciesPage,
})
