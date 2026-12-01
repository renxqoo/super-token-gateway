import { createFileRoute } from '@tanstack/react-router'
import { PluginReleasesPage } from '@/features/plugin-center/plugin-releases-page'

export const Route = createFileRoute('/_authenticated/plugin-releases')({
  component: PluginReleasesPage,
})
