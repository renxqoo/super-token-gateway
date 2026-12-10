import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/pricing-modifiers')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/pricing/rules',
      search: { ...search, tab: 'modifiers' } as never,
      replace: true,
    })
  },
})
