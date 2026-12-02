import { useNavigate, useSearch } from '@tanstack/react-router'
import { type ListSearch, type SearchPatch } from '@/lib/list-search'

export function useListState() {
  const search: ListSearch & Record<string, unknown> = useSearch({
    strict: false,
  })
  const navigate = useNavigate()

  function updateSearch(patch: SearchPatch) {
    const merge = (previous: Record<string, unknown>) => ({
      ...previous,
      ...patch,
    })
    void navigate({ to: '.', search: merge as never })
  }

  return { search, updateSearch }
}
