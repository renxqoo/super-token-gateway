import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { ResetPasswordPage } from '@/features/auth/reset-password-page'

export const Route = createFileRoute('/(auth)/reset-password')({
  validateSearch: z.object({
    token: z.string().optional().catch(undefined),
  }),
  component: function ResetPasswordRoute() {
    const { token } = Route.useSearch()
    return <ResetPasswordPage initialToken={token} />
  },
})
