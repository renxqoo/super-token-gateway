import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { AuditLogsPage } from '@/features/monitoring/audit-logs-page'

export const Route = createFileRoute('/_authenticated/ops/audit-logs')({
  validateSearch: listSearch(
    'actor',
    'action',
    'target_type',
    'target_id',
    'from',
    'to'
  ),
  component: AuditLogsPage,
})
