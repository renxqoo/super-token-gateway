import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { PluginsHubPage } from '@/features/plugin-center/plugins-hub-page'

export const Route = createFileRoute('/_authenticated/plugins')({
  validateSearch: listSearch('tab', 'search', 'capability', 'status'),
  component: PluginsHubPage,
})
