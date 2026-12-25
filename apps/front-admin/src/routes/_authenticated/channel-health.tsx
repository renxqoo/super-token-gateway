import { createFileRoute } from '@tanstack/react-router'
import { ChannelHealthPage } from '@/features/channel-health/channel-health-page'

export const Route = createFileRoute('/_authenticated/channel-health')({
  component: ChannelHealthPage,
})
