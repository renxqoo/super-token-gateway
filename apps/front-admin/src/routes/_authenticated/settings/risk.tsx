import { createFileRoute } from '@tanstack/react-router'
import { RiskSettingsPage } from '@/features/settings/risk-settings-page'

export const Route = createFileRoute('/_authenticated/settings/risk')({
  component: RiskSettingsPage,
})
