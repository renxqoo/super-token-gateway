import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/points/sales')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/finance/points',
      search: { ...search, tab: 'sales' } as never,
      replace: true,
    })
  },
})
