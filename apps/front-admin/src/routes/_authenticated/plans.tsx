import { createFileRoute } from '@tanstack/react-router'
import { PlansPage } from '@/features/commerce/plans-page'

export const Route = createFileRoute('/_authenticated/plans')({
  component: PlansPage,
})
