import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { OpsHealthHubPage } from '@/features/monitoring/ops-health-hub-page'

export const Route = createFileRoute('/_authenticated/ops/health')({
  validateSearch: listSearch(
    'tab',
    'window',
    'model',
    'channel_id',
    'disposition'
  ),
  component: OpsHealthHubPage,
})
