import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { OrgsPage } from '@/features/orgs/orgs-page'

const orgsSearchSchema = z.object({
  q: z.string().optional(),
})

export const Route = createFileRoute('/_authenticated/orgs')({
  validateSearch: (search) => orgsSearchSchema.parse(search),
  component: OrgsPage,
})
