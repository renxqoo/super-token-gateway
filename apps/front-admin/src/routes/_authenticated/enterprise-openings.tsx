import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { textFilter } from '@/lib/list-search'
import { OpeningsPage } from '@/features/enterprise/openings-page'

export const Route = createFileRoute('/_authenticated/enterprise-openings')({
  validateSearch: z.object({ id: textFilter }),
  component: OpeningsPage,
})
