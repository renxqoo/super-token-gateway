import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ChannelsPage } from '@/features/upstream/channels-page'

export const Route = createFileRoute('/_authenticated/channels')({
  validateSearch: listSearch('search', 'account_id', 'enabled'),
  component: ChannelsPage,
})
