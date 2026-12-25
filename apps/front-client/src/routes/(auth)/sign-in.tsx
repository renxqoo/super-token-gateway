import { z } from 'zod'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { useAuthStore } from '@/stores/auth-store'
import { SignInPage } from '@/features/auth/auth-pages'

export const Route = createFileRoute('/(auth)/sign-in')({
  validateSearch: z.object({
    redirect: z.string().optional().catch(undefined),
    referral_code: z.string().optional().catch(undefined),
  }),
  beforeLoad: ({ search }) => {
    if (useAuthStore.getState().session) {
      throw redirect({ href: safeRedirect(search.redirect) })
    }
  },
  component: function SignInRoute() {
    const { redirect: target, referral_code } = Route.useSearch()
    return <SignInPage redirect={target} referralCode={referral_code} />
  },
})
