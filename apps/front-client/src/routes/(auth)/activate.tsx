import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { ActivatePage } from '@/features/auth/auth-pages'

export const Route = createFileRoute('/(auth)/activate')({
  validateSearch: z.object({
    token: z.string().optional().catch(undefined),
  }),
  component: function ActivateRoute() {
    const { token } = Route.useSearch()
    return <ActivatePage initialToken={token} />
  },
})
