import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/plugin-releases')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/plugins',
      search: { ...search, tab: 'releases' } as never,
      replace: true,
    })
  },
})
