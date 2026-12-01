import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { AuditLogsPage } from '@/features/monitoring/audit-logs-page'

export const Route = createFileRoute('/_authenticated/audit-logs')({
  validateSearch: listSearch(),
  component: AuditLogsPage,
})
