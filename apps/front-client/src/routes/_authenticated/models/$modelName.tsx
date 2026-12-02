import { createFileRoute } from '@tanstack/react-router'
import { ModelDetailPage } from '@/features/models/model-detail-page'

export const Route = createFileRoute('/_authenticated/models/$modelName')({
  component: function ModelDetailRoute() {
    const { modelName } = Route.useParams()
    return <ModelDetailPage modelName={modelName} />
  },
})
