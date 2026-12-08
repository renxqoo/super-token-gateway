import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/currencies')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/pricing/fx',
      search: { ...search, tab: 'currencies' } as never,
      replace: true,
    })
  },
})
