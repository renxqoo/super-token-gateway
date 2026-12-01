import { useCallback, useState } from 'react'
import { z } from 'zod'
import { useQueryClient } from '@tanstack/react-query'
import { releasesApi } from '@/api'
import {
  type RouteReleaseChange,
  type RouteReleaseInput,
  type RoutingDeployment,
} from '@/api/releases'
import { createUuid } from '@/lib/uuid'
import { integer, weightSchema } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { ApiForm, ConfirmAction, NumberField } from '@/components/form'
import { RouteChanges } from './route-changes'
import { submitRelease } from './submit-release'

const schema = z.object({
  first_priority: integer('优先级', 0, 1000),
  first_weight: weightSchema,
  second_priority: integer('优先级', 0, 1000),
  second_weight: weightSchema,
})

type Draft = { request: RouteReleaseInput; changes: RouteReleaseChange[] }

type RouteReleaseFormProps = {
  model: string
  epoch: number
  routes: [RoutingDeployment, RoutingDeployment]
  onPublish: (releaseId: string) => void
}

export function RouteReleaseForm({
  model,
  epoch,
  routes: [first, second],
  onPublish,
}: RouteReleaseFormProps) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [publishing, setPublishing] = useState(false)
  const clearDraft = useCallback(() => setDraft(null), [])

  return (
    <div className='space-y-4'>
      <ApiForm
        schema={schema}
        defaultValues={{
          first_priority: first.priority,
          first_weight: first.weight,
          second_priority: second.priority,
          second_weight: second.weight,
        }}
        submitText='校验变更'
        successText='变更校验通过'
        onEdit={clearDraft}
        onSubmit={async (values) => {
          setDraft(null)
          const request: RouteReleaseInput = {
            id: createUuid(),
            expected_epoch: epoch,
            targets: [
              {
                route_id: first.id,
                expected_revision: first.source_revision,
                priority: values.first_priority,
                weight: values.first_weight,
              },
              {
                route_id: second.id,
                expected_revision: second.source_revision,
                priority: values.second_priority,
                weight: values.second_weight,
              },
            ],
          }
          const { data, pending } = await releasesApi.validateRouteRelease(
            model,
            request
          )
          return { pending, data: { request, changes: data.changes } }
        }}
        onDone={({ data }) => setDraft(data)}
      >
        {({ control }) => (
          <>
            <p className='full text-sm font-medium'>{first.upstream_model}</p>
            <NumberField
              control={control}
              name='first_priority'
              label='优先级'
            />
            <NumberField
              control={control}
              name='first_weight'
              label='权重'
              step='any'
            />
            <p className='full text-sm font-medium'>{second.upstream_model}</p>
            <NumberField
              control={control}
              name='second_priority'
              label='优先级'
            />
            <NumberField
              control={control}
              name='second_weight'
              label='权重'
              step='any'
            />
          </>
        )}
      </ApiForm>
      {draft && (
        <div className='space-y-3'>
          <RouteChanges changes={draft.changes} />
          <Button onClick={() => setPublishing(true)}>发布变更</Button>
        </div>
      )}
      {publishing && draft && (
        <ConfirmAction
          title='发布路由变更'
          description={`将同时调整 ${model} 的两条路由，生效后会改变流量分配。`}
          confirmText='确认发布'
          successText='路由变更已发布'
          pendingText='发布已受理，正在生效'
          refresh={['routes', 'route-release']}
          onConfirm={async () => {
            const response = await submitRelease(
              () => releasesApi.publishRouteRelease(model, draft.request),
              () => onPublish(draft.request.id)
            )
            void queryClient.invalidateQueries({ queryKey: ['routing'] })
            return response
          }}
          onClose={() => setPublishing(false)}
        />
      )}
    </div>
  )
}
