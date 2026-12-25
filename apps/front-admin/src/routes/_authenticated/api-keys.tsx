import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { ApiKeysPage } from '@/features/api-keys/api-keys-page'

const apiKeysSearchSchema = z.object({
  organization_id: z.string().trim().min(1).optional().catch(undefined),
})

export const Route = createFileRoute('/_authenticated/api-keys')({
  validateSearch: apiKeysSearchSchema,
  component: ApiKeysPage,
})
