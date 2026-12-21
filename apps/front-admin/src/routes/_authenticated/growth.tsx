import { createFileRoute } from '@tanstack/react-router'
import { GrowthPage } from '@/features/commerce/growth-page'

export const Route = createFileRoute('/_authenticated/growth')({
  component: GrowthPage,
})
