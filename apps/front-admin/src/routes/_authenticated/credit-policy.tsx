import { createFileRoute } from '@tanstack/react-router'
import { CreditPolicyPage } from '@/features/billing/credit-policy-page'

export const Route = createFileRoute('/_authenticated/credit-policy')({
  component: CreditPolicyPage,
})
