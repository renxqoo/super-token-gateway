import { createFileRoute } from '@tanstack/react-router'
import { OrgsPage } from '@/features/orgs/orgs-page'

export const Route = createFileRoute('/_authenticated/orgs')({
  component: OrgsPage,
})
