import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { BillingPage, type BillingTab } from '@/features/billing/billing-page'

const billingTabSchema = z
  .enum([
    'topup',
    'subscriptions',
    'invoices',
    'redeem',
    'referrals',
    'transactions',
  ])
  .optional()
  .catch(undefined)

export const Route = createFileRoute('/_authenticated/billing')({
  validateSearch: z.object({
    tab: billingTabSchema,
  }),
  component: function BillingRoute() {
    const { tab } = Route.useSearch()
    return <BillingPage activeTab={(tab ?? 'topup') as BillingTab} />
  },
})
