import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { ModelsPage } from '@/features/models/models-page'

export const Route = createFileRoute('/_authenticated/models')({
  validateSearch: listSearch(),
  component: ModelsPage,
})
