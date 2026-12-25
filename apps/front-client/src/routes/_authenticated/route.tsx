import { createFileRoute, redirect } from '@tanstack/react-router'
import { authApi } from '@/api'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { ClientShell } from '@/components/layout/client-shell'

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: async ({ location }) => {
    const session = await authApi.ensureSession()
    if (!session) {
      throw redirect({
        to: '/sign-in',
        search: { redirect: safeRedirect(location.href) },
        replace: true,
      })
    }
  },
  component: ClientShell,
})
