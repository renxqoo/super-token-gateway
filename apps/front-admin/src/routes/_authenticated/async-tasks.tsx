import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/async-tasks')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/finance/ledger',
      search: { ...search, tab: 'async-tasks' } as never,
      replace: true,
    })
  },
})
