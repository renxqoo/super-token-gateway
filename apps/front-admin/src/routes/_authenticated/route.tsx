import { createFileRoute, redirect } from '@tanstack/react-router'
import { authApi, quickstartApi } from '@/api'
import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { AuthenticatedLayout } from '@/components/layout/authenticated-layout'

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: async ({ location }) => {
    const session = await authApi.ensureSession()
    if (session) return
    const status = await quickstartApi.getStatus().catch(() => null)
    if (status && !status.initialized && !status.has_super_admin) {
      throw redirect({ to: '/quickstart' })
    }
    throw redirect({
      to: '/sign-in',
      search: { redirect: safeRedirect(location.href) },
    })
  },
  component: AuthenticatedLayout,
})
