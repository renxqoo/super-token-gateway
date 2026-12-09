import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { UserDetailPage } from '@/features/users/user-detail-page'

export const Route = createFileRoute('/_authenticated/users/$userId')({
  validateSearch: z.object({ orgId: z.uuid().optional().catch(undefined) }),
  component: UserDetailPage,
})
