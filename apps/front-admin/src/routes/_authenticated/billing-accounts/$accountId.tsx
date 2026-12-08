import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { WalletPage } from '@/features/billing/wallet-page'

export const Route = createFileRoute(
  '/_authenticated/billing-accounts/$accountId'
)({
  validateSearch: listSearch('tab'),
  component: WalletPage,
})
