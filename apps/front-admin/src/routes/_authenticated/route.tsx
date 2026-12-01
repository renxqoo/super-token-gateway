import { createFileRoute, redirect } from '@tanstack/react-router'
import { useAuthStore } from '@/stores/auth-store'
import { safeRedirect } from '@/lib/safe-redirect'
import { AuthenticatedLayout } from '@/components/layout/authenticated-layout'

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: ({ location }) => {
    if (!useAuthStore.getState().session)
      throw redirect({
        to: '/sign-in',
        search: { redirect: safeRedirect(location.href) },
      })
  },
  component: AuthenticatedLayout,
})
