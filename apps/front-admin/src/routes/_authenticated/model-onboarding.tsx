import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { textFilter } from '@/lib/list-search'
import { ModelOnboardingPage } from '@/features/releases/onboarding-page'

export const Route = createFileRoute('/_authenticated/model-onboarding')({
  validateSearch: z.object({ model: textFilter, release: textFilter }),
  component: ModelOnboardingPage,
})
