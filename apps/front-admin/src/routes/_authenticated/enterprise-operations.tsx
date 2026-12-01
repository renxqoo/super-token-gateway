import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { textFilter } from '@/lib/list-search'
import { EnterpriseOperationsPage } from '@/features/enterprise/operations-page'

export const Route = createFileRoute('/_authenticated/enterprise-operations')({
  validateSearch: z.object({ orgId: textFilter }),
  component: EnterpriseOperationsPage,
})
