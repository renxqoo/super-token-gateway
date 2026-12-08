import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/enterprise-openings')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/organizations',
      search: { ...search, tab: 'openings' } as never,
      replace: true,
    })
  },
})
