import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { UsageMonitorPage } from '@/features/monitoring/usage-monitor-page'

export const Route = createFileRoute('/_authenticated/usage-monitor')({
  validateSearch: listSearch('disposition', 'channel_id'),
  component: UsageMonitorPage,
})
