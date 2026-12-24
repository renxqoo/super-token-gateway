import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { RequestLogsPage } from '@/features/request-logs/request-logs-page'

const requestLogsSearchSchema = z.object({
  tab: z.enum(['logs', 'charges', 'archives']).optional().catch(undefined),
  organization_id: z.string().trim().min(1).optional().catch(undefined),
})

export const Route = createFileRoute('/_authenticated/request-logs')({
  validateSearch: requestLogsSearchSchema,
  component: RequestLogsPage,
})
