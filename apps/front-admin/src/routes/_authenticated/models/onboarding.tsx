import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ModelOnboardingPage } from '@/features/releases/onboarding-page'

export const Route = createFileRoute('/_authenticated/models/onboarding')({
  validateSearch: listSearch('model', 'release'),
  component: ModelOnboardingPage,
})
