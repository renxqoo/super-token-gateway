import { z } from 'zod'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useAuthStore } from '@/stores/auth-store'
import { safeRedirect } from '@/lib/safe-redirect'
import { SignInPage } from '@/features/auth/auth-pages'

export const Route = createFileRoute('/(auth)/sign-in')({
  validateSearch: z.object({
    redirect: z.string().optional().catch(undefined),
  }),
  beforeLoad: ({ search }) => {
    if (useAuthStore.getState().session) {
      throw redirect({ to: safeRedirect(search.redirect) })
    }
  },
  component: function SignInRoute() {
    const { redirect: target } = Route.useSearch()
    return <SignInPage redirect={target} />
  },
})
