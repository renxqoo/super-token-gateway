import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { InvitationsPage } from '@/features/users/invitations-page'

export const Route = createFileRoute('/_authenticated/invitations')({
  validateSearch: listSearch(),
  component: InvitationsPage,
})
