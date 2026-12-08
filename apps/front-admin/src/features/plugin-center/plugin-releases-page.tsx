import { useCallback, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { parityApi, pluginsApi, releasesApi } from '@/api'
import {
  type PluginReleaseInput,
  type PluginReleaseResult,
} from '@/api/plugins'
import { type JsonObject } from '@/api/shared'
import { jsonObjectText, uuidSchema } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { JsonView } from '@/components/display/json-view'
import {
  ApiForm,
  ConfirmAction,
  TextField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { ReleaseSummary } from '@/features/releases/release-summary'
import { createRollbackRequest } from '@/features/releases/rollback-request'
import { IdLookup } from '@/features/shared/id-lookup'
import { ReleaseHistoryCard } from '@/features/shared/release-history-card'
import {
  emptyTarget,
  pluginReleaseSchema,
  toPluginRelease,
} from './plugin-release-form'
import { ReleaseTargetsField } from './release-targets-field'

type Draft = { request: PluginReleaseInput; changes: JsonObject[] }
type ResultProps = { onResult: (result: PluginReleaseResult) => void }

const refresh = ['plugins', 'channels', 'routes', 'routing']
const samplesHint =
  '用于发布前的预检，以插件版本 ID 为键，例如 {"插件 ID": {"text": "示例文本"}}。'

const rollbackSchema = z.object({
  release_id: z.string().trim().pipe(uuidSchema),
  samples: jsonObjectText,
})

function PublishCard({ onResult }: ResultProps) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [publishing, setPublishing] = useState(false)
  const clearDraft = useCallback(() => setDraft(null), [])

  return (
    <SectionCard
      title='发布插件'
      description='一次可以发布多个目标。发布前需要先通过预检。'
    >
      <ApiForm
        schema={pluginReleaseSchema}
        defaultValues={{ targets: [{ ...emptyTarget }], samples: '{}' }}
        submitText='校验发布'
        successText='发布校验通过'
        onEdit={clearDraft}
        onSubmit={async (values) => {
          setDraft(null)
          const { config_epoch } = await releasesApi.getEpoch()
          const request = toPluginRelease(values, config_epoch)
          const { data, pending } = await pluginsApi.validateRelease(request)
          return { pending, data: { request, changes: data.changes } }
        }}
        onDone={({ data }) => setDraft(data)}
      >
        {({ control }) => (
          <>
            <ReleaseTargetsField control={control} />
            <div className='full'>
              <TextareaField
                control={control}
                name='samples'
                label='预检样例（JSON）'
                description={samplesHint}
                rows={8}
                code
              />
            </div>
          </>
        )}
      </ApiForm>
      {draft && (
        <div className='space-y-3'>
          <p className='flex flex-wrap items-center gap-2 text-sm'>
            发布 ID：
            <CopyableText value={draft.request.id} />
          </p>
          <JsonView value={draft.changes} />
          <Button onClick={() => setPublishing(true)}>发布</Button>
        </div>
      )}
      {publishing && draft && (
        <ConfirmAction
          title='发布插件变更'
          description={`将发布 ${draft.request.targets.length} 个目标，生效后会影响线上请求。`}
          confirmText='确认发布'
          successText='插件变更已发布'
          refresh={refresh}
          onConfirm={async () => {
            const response = await pluginsApi.publishRelease(draft.request)
            onResult(response.data)
            setDraft(null)
            return response
          }}
          onClose={() => setPublishing(false)}
        >
          <p className='text-sm break-all'>
            请记下发布 ID，回滚时需要使用：{draft.request.id}
          </p>
        </ConfirmAction>
      )}
    </SectionCard>
  )
}

function ReleaseLookupCard({
  releaseId,
  onChange,
}: {
  releaseId: string
  onChange: (value: string) => void
}) {
  const query = useQuery({
    queryKey: ['plugin-release', releaseId],
    queryFn: () => parityApi.getPluginRelease(releaseId),
    enabled: Boolean(releaseId),
  })
  return (
    <SectionCard
      title='查询发布记录'
      description='按发布 ID 查询插件发布详情与各节点生效状态。'
    >
      <IdLookup label='发布 ID' value={releaseId} onLookup={onChange} />
      {releaseId && (
        <QueryContent query={query}>
          {(data) => <JsonView value={data} />}
        </QueryContent>
      )}
    </SectionCard>
  )
}

function RollbackCard({
  initialReleaseId,
  onResult,
}: ResultProps & { initialReleaseId: string }) {
  const [request] = useState(() => createRollbackRequest(releasesApi.getEpoch))
  return (
    <SectionCard
      title='回滚发布'
      description='可点击上方发布历史中的“回滚”自动填入发布 ID，或手动输入后执行预检回滚。'
    >
      <ApiForm
        key={initialReleaseId}
        schema={rollbackSchema}
        defaultValues={{ release_id: initialReleaseId, samples: '{}' }}
        submitText='预检并回滚'
        destructive
        successText='插件发布已回滚'
        refresh={refresh}
        onEdit={request.reset}
        onSubmit={({ release_id, samples }) =>
          request.send((body) =>
            pluginsApi.rollbackRelease(release_id, { ...body, samples })
          )
        }
        onDone={({ data }) => onResult(data)}
      >
        {({ control }) => (
          <>
            <div className='full'>
              <TextField
                control={control}
                name='release_id'
                label='要回滚的发布 ID'
              />
            </div>
            <div className='full'>
              <TextareaField
                control={control}
                name='samples'
                label='预检样例（JSON）'
                description={samplesHint}
                rows={6}
                code
              />
            </div>
          </>
        )}
      </ApiForm>
    </SectionCard>
  )
}

export function PluginReleasesPage() {
  const [result, setResult] = useState<PluginReleaseResult | null>(null)
  const [selectedReleaseId, setSelectedReleaseId] = useState('')
  const [rollbackReleaseId, setRollbackReleaseId] = useState('')
  return (
    <PageLayout
      title='插件发布'
      description='启用插件版本、更换渠道插件或设置路由的内容插件，并可查看完整发布历史与回滚。'
    >
      {result && (
        <SectionCard
          title='最近一次操作结果'
          description='节点状态是操作完成时的结果，可通过下方发布历史随时再次查看。'
        >
          <ReleaseSummary release={result} status='COMMITTED' />
          <details>
            <summary className='cursor-pointer text-sm'>查看变更内容</summary>
            <JsonView
              className='mt-2'
              value={{
                changes: result.changes,
                channel_bindings: result.channel_bindings,
              }}
            />
          </details>
        </SectionCard>
      )}
      <ReleaseHistoryCard
        kind='PLUGIN'
        title='插件发布历史'
        description='按配置纪元倒序展示插件发布与回滚记录，支持一键查看节点状态或填入回滚表单。'
        onInspect={(item) => setSelectedReleaseId(item.id)}
        onRollback={(item) => setRollbackReleaseId(item.id)}
      />
      <PublishCard onResult={setResult} />
      <ReleaseLookupCard
        releaseId={selectedReleaseId}
        onChange={setSelectedReleaseId}
      />
      <RollbackCard initialReleaseId={rollbackReleaseId} onResult={setResult} />
    </PageLayout>
  )
}
