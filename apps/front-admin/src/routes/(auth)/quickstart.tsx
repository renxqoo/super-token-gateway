import { createFileRoute } from '@tanstack/react-router'
import { authApi } from '@/api'
import { QuickstartPage } from '@/features/auth/quickstart-page'

export const Route = createFileRoute('/(auth)/quickstart')({
  beforeLoad: async () => {
    await authApi.ensureSession()
  },
  component: QuickstartPage,
})
