import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ChannelHealthPage } from '@/features/monitoring/channel-health-page'

export const Route = createFileRoute('/_authenticated/channel-health')({
  validateSearch: listSearch('window', 'channel_id', 'model'),
  component: ChannelHealthPage,
})
