import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { VerifyEmailPage } from '@/features/auth/verify-email-page'

export const Route = createFileRoute('/(auth)/verify-email')({
  validateSearch: z.object({
    token: z.string().optional().catch(undefined),
  }),
  component: function VerifyEmailRoute() {
    const { token } = Route.useSearch()
    return <VerifyEmailPage initialToken={token} />
  },
})
