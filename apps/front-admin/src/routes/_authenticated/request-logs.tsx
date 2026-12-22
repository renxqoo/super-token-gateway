import { createFileRoute } from '@tanstack/react-router'
import { RequestLogsPage } from '@/features/request-logs/request-logs-page'

export const Route = createFileRoute('/_authenticated/request-logs')({
  component: RequestLogsPage,
})
