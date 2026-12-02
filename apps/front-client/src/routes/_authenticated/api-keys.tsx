import { createFileRoute } from '@tanstack/react-router'
import { ApiKeysPage } from '@/features/keys/api-keys-page'

export const Route = createFileRoute('/_authenticated/api-keys')({
  component: ApiKeysPage,
})
