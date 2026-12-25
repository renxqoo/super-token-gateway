import { createFileRoute } from '@tanstack/react-router'
import { UsageMonitorPage } from '@/features/usage-monitor/usage-monitor-page'

export const Route = createFileRoute('/_authenticated/usage-monitor')({
  component: UsageMonitorPage,
})
