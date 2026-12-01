import { createFileRoute } from '@tanstack/react-router'
import { WalletPage } from '@/features/billing/wallet-page'

export const Route = createFileRoute(
  '/_authenticated/billing-accounts/$accountId'
)({
  component: WalletPage,
})
