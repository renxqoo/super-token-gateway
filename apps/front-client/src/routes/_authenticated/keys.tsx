import { createFileRoute } from '@tanstack/react-router'
import { ApiKeysPage } from '@/features/keys/api-keys-page'

export const Route = createFileRoute('/_authenticated/keys')({
  component: ApiKeysPage,
})
