import { createFileRoute } from '@tanstack/react-router'
import { PluginsPage } from '@/features/plugin-center/plugins-page'

export const Route = createFileRoute('/_authenticated/plugin-center')({
  component: PluginsPage,
})
