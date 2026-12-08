import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/pricing-overrides')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/pricing/rules',
      search: { ...search, tab: 'overrides' } as never,
      replace: true,
    })
  },
})
