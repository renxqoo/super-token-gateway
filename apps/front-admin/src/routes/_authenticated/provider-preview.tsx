import { createFileRoute } from '@tanstack/react-router'
import { ProviderPreviewPage } from '@/features/plugin-center/provider-preview-page'

export const Route = createFileRoute('/_authenticated/provider-preview')({
  component: ProviderPreviewPage,
})
