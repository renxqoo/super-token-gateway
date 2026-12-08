import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/ledger-entries')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/finance/ledger',
      search: { ...search, tab: 'entries' } as never,
      replace: true,
    })
  },
})
