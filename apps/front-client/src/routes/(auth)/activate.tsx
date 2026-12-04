import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { ActivatePage } from '@/features/auth/auth-pages'

function extractInvitationFromHash(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const raw = window.location.hash.replace(/^#/, '')
  if (!raw) return undefined
  const params = new URLSearchParams(raw)
  return params.get('invitation') ?? params.get('token') ?? undefined
}

export const Route = createFileRoute('/(auth)/activate')({
  validateSearch: z.object({
    token: z.string().optional().catch(undefined),
  }),
  component: function ActivateRoute() {
    const { token } = Route.useSearch()
    return <ActivatePage initialToken={token ?? extractInvitationFromHash()} />
  },
})
