import { z } from 'zod'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { useAuthStore } from '@/stores/auth-store'
import { RegisterPage } from '@/features/auth/auth-pages'

export const Route = createFileRoute('/(auth)/register')({
  validateSearch: z.object({
    redirect: z.string().optional().catch(undefined),
    referral_code: z.string().optional().catch(undefined),
    ref: z.string().optional().catch(undefined),
  }),
  beforeLoad: ({ search }) => {
    if (useAuthStore.getState().session) {
      throw redirect({ href: safeRedirect(search.redirect) })
    }
  },
  component: function RegisterRoute() {
    const { redirect: target, referral_code, ref } = Route.useSearch()
    return (
      <RegisterPage redirect={target} referralCode={referral_code ?? ref} />
    )
  },
})
