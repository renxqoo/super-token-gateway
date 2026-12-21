import { createFileRoute } from '@tanstack/react-router'
import { QuickstartPage } from '@/features/auth/quickstart-page'

export const Route = createFileRoute('/(auth)/quickstart')({
  component: QuickstartPage,
})
