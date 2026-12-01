import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { UsersPage } from '@/features/users/users-page'

export const Route = createFileRoute('/_authenticated/users')({
  validateSearch: listSearch(),
  component: UsersPage,
})
