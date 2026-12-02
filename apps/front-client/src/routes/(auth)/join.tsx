import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { JoinOrgPage } from '@/features/auth/auth-pages'

export const Route = createFileRoute('/(auth)/join')({
  validateSearch: z.object({
    token: z.string().optional().catch(undefined),
  }),
  component: function JoinRoute() {
    const { token } = Route.useSearch()
    return <JoinOrgPage initialToken={token} />
  },
})
