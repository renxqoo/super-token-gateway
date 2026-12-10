import { createFileRoute } from '@tanstack/react-router'
import { OrganizationPage } from '@/features/organization/organization-page'

export const Route = createFileRoute('/_authenticated/organization')({
  validateSearch: (search: Record<string, unknown>): { apply?: string } =>
    typeof search.apply === 'string' ? { apply: search.apply } : {},
  component: OrganizationPage,
})
