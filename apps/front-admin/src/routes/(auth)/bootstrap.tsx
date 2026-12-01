import { createFileRoute, redirect } from '@tanstack/react-router'
import { useAuthStore } from '@/stores/auth-store'
import { Bootstrap } from '@/features/auth/bootstrap'

export const Route = createFileRoute('/(auth)/bootstrap')({
  beforeLoad: () => {
    if (useAuthStore.getState().session) throw redirect({ to: '/' })
  },
  component: Bootstrap,
})
