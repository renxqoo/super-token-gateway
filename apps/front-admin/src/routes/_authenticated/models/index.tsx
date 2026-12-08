import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ModelsHubPage } from '@/features/models/models-hub-page'

export const Route = createFileRoute('/_authenticated/models/')({
  validateSearch: listSearch(
    'tab',
    'search',
    'is_public',
    'enabled',
    'model_name',
    'channel_id',
    'model',
    'release'
  ),
  component: ModelsHubPage,
})
