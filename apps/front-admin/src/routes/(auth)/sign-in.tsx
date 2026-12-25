import { z } from 'zod'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { authApi } from '@/api'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { SignInPage } from '@/features/auth/sign-in-page'

const signInSearchSchema = z.object({
  redirect: z.string().optional(),
})

export const Route = createFileRoute('/(auth)/sign-in')({
  validateSearch: signInSearchSchema,
  beforeLoad: async ({ search }) => {
    const session = await authApi.ensureSession()
    if (session) {
      throw redirect({ href: safeRedirect(search.redirect), replace: true })
    }
  },
  component: function SignInRouteComponent() {
    const search = Route.useSearch()
    return <SignInPage redirectTo={search.redirect} />
  },
})
