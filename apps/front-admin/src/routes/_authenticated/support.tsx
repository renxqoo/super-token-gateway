import { createFileRoute } from '@tanstack/react-router'
import { AdminSupportPage } from '@/features/support/support-page'

export const Route = createFileRoute('/_authenticated/support')({
  component: AdminSupportPage,
})
