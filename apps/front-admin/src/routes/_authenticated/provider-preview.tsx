import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/provider-preview')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/ops/requests',
      search: { ...search, tab: 'provider-preview' } as never,
      replace: true,
    })
  },
})
