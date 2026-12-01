import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ModelRoutesPage } from '@/features/models/routes-page'

export const Route = createFileRoute('/_authenticated/model-routes')({
  validateSearch: listSearch(),
  component: ModelRoutesPage,
})
