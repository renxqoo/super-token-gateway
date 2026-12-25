import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { authApi } from '@/api'
import { JoinOrgPage } from '@/features/auth/auth-pages'

function extractInvitationFromHash(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const raw = window.location.hash.replace(/^#/, '')
  if (!raw) return undefined
  const params = new URLSearchParams(raw)
  return params.get('invitation') ?? params.get('token') ?? undefined
}

export const Route = createFileRoute('/(auth)/join')({
  validateSearch: z.object({
    token: z.string().optional().catch(undefined),
  }),
  beforeLoad: async () => {
    await authApi.ensureSession()
  },
  component: function JoinRoute() {
    const { token } = Route.useSearch()
    return <JoinOrgPage initialToken={token ?? extractInvitationFromHash()} />
  },
})
