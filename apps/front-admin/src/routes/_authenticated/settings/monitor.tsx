import { createFileRoute } from '@tanstack/react-router'
import { MonitorSettingsPage } from '@/features/settings/monitor-settings-page'

export const Route = createFileRoute('/_authenticated/settings/monitor')({
  component: MonitorSettingsPage,
})
