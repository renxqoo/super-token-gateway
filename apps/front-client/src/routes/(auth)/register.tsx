import { createFileRoute, redirect } from '@tanstack/react-router'
import { useAuthStore } from '@/stores/auth-store'
import { RegisterPage } from '@/features/auth/auth-pages'

export const Route = createFileRoute('/(auth)/register')({
  beforeLoad: () => {
    if (useAuthStore.getState().session) throw redirect({ to: '/' })
  },
  component: RegisterPage,
})
