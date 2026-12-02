import { createFileRoute } from '@tanstack/react-router'
import { UsagePage } from '@/features/usage/usage-page'

export const Route = createFileRoute('/_authenticated/usage')({
  component: UsagePage,
})
