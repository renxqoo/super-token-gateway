import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { releasesApi } from '@/api'
import { type RoutingDeployment } from '@/api/releases'
import { describeError } from '@/lib/api-error'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { ChannelName } from '@/features/shared/entity-name'
import { ReleaseHistoryCard } from '@/features/shared/release-history-card'
import { ModelPicker } from './model-picker'
import { ReleaseLookup } from './release-lookup'
import { releasePollInterval } from './release-progress'
import { ReleaseSummary } from './release-summary'
import { createRollbackRequest } from './rollback-request'
import { RouteChanges } from './route-changes'
import { RouteReleaseForm } from './route-release-form'
import { submitRelease } from './submit-release'

type RoutingProps = { model: string; onPublish: (releaseId: string) => void }

function Routing({ model, onPublish }: RoutingProps) {
  const [selected, setSelected] = useState<string[]>([])
  const query = useQuery({
    queryKey: ['routing', model],
    queryFn: () => releasesApi.getRouting(model),
  })

  const columns: ColumnDef<RoutingDeployment>[] = [
    {
      id: 'select',
      header: '选择',
      cell: ({ row: { original } }) => {
        const checked = selected.includes(original.id)
        return (
          <Checkbox
            aria-label={`选择 ${original.upstream_model}`}
            checked={checked}
            disabled={!checked && selected.length === 2}
            onCheckedChange={() =>
              setSelected(
                checked
                  ? selected.filter((id) => id !== original.id)
                  : [...selected, original.id]
              )
            }
          />
        )
      },
    },
    {
      accessorKey: 'channel_id',
      header: '渠道',
      cell: ({ row }) => <ChannelName id={row.original.channel_id} />,
    },
    { accessorKey: 'upstream_model', header: '上游模型' },
    { accessorKey: 'priority', header: '优先级' },
    { accessorKey: 'weight', header: '权重' },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    { accessorKey: 'source_revision', header: '修订版本' },
  ]

  return (
    <QueryContent query={query}>
      {({ config_epoch, routes }) => {
        const [first, second] = selected.flatMap(
          (id) => routes.find((item) => item.id === id) ?? []
        )
        return (
          <div className='space-y-6'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <p className='text-sm text-muted-foreground'>
                配置版本 {config_epoch}
                。请选择两条路由，同时调整它们的优先级和权重。
              </p>
              <Button
                size='sm'
                variant='outline'
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                刷新
              </Button>
            </div>
            <DataGrid
              rows={routes}
              columns={columns}
              getRowId={(item) => item.id}
              emptyText='该模型没有路由'
            />
            {first && second && (
              <RouteReleaseForm
                key={[
                  config_epoch,
                  first.id,
                  first.source_revision,
                  second.id,
                  second.source_revision,
                ].join(':')}
                model={model}
                epoch={config_epoch}
                routes={[first, second]}
                onPublish={onPublish}
              />
            )}
          </div>
        )
      }}
    </QueryContent>
  )
}

type ReleaseTarget = { model: string; release: string }

type RollbackDialogProps = ReleaseTarget & {
  onSubmitted: (releaseId: string) => void
  onClose: () => void
}

function RollbackDialog({
  model,
  release,
  onSubmitted,
  onClose,
}: RollbackDialogProps) {
  const [request] = useState(() => createRollbackRequest(releasesApi.getEpoch))
  return (
    <ConfirmAction
      title='回滚路由发布'
      description='恢复此次发布前的优先级和权重。如果相关路由后来又有改动，回滚会失败。'
      confirmText='确认回滚'
      destructive
      successText='路由发布已回滚'
      pendingText='回滚已受理，正在生效'
      refresh={['routes', 'routing', 'route-release']}
      onConfirm={() =>
        request.send((body) =>
          submitRelease(
            () => releasesApi.rollbackRouteRelease(model, release, body),
            () => onSubmitted(body.id)
          )
        )
      }
      onClose={onClose}
    />
  )
}

type ReleaseStatusProps = ReleaseTarget & { onRollback: () => void }

function ReleaseStatus({ model, release, onRollback }: ReleaseStatusProps) {
  const query = useQuery({
    queryKey: ['route-release', model, release],
    queryFn: () => releasesApi.getRouteRelease(model, release),
    refetchInterval: ({ state }) =>
      describeError(state.error).code === 'not_found'
        ? false
        : releasePollInterval(state.data?.data, state.dataUpdateCount),
  })
  if (query.isError && describeError(query.error).code === 'not_found')
    return <p role='status'>未找到该模型的发布记录，请核对模型和发布 ID。</p>
  return (
    <QueryContent query={query}>
      {({ data }) => (
        <div className='space-y-4'>
          <ReleaseSummary release={data} status={data.state ?? 'COMMITTED'} />
          {data.changes && <RouteChanges changes={data.changes} />}
          <div className='flex gap-2'>
            <Button
              size='sm'
              variant='outline'
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              刷新状态
            </Button>
            <Button
              size='sm'
              variant='destructive'
              disabled={data.state === 'PENDING'}
              onClick={onRollback}
            >
              回滚此次发布
            </Button>
          </div>
        </div>
      )}
    </QueryContent>
  )
}

export function RouteReleasesPage() {
  const search = useSearch({ strict: false }) as {
    model?: string
    release?: string
  }
  const navigate = useNavigate()
  const model = typeof search.model === 'string' ? search.model : undefined
  const release =
    typeof search.release === 'string' ? search.release : undefined
  const [rollback, setRollback] = useState<ReleaseTarget | null>(null)
  const track = (nextModel: string, nextRelease: string) =>
    void navigate({
      to: '.',
      search: ((prev: Record<string, unknown>) => ({
        ...prev,
        model: nextModel,
        release: nextRelease,
      })) as never,
    })

  return (
    <PageLayout
      title='路由发布'
      description='同时调整同一模型的两条路由，查看各节点是否生效，并支持回滚。'
    >
      <SectionCard title='调整流量'>
        <ModelPicker
          value={model}
          onChange={(next) =>
            void navigate({
              to: '.',
              search: ((prev: Record<string, unknown>) => ({
                ...prev,
                model: next,
                release: undefined,
              })) as never,
            })
          }
        />
        {model && (
          <Routing
            key={model}
            model={model}
            onPublish={(id) => track(model, id)}
          />
        )}
      </SectionCard>
      <ReleaseHistoryCard
        kind='ROUTE'
        modelName={model || undefined}
        title='路由发布历史'
        description='展示近期路由流量切换与回滚单，点击“查看状态”可直接加载节点确认详情。'
        onInspect={(item) => {
          if (item.model_name) track(item.model_name, item.id)
        }}
        onRollback={(item) => {
          if (item.model_name)
            setRollback({ model: item.model_name, release: item.id })
        }}
      />
      <SectionCard
        title='发布状态'
        description='使用模型与发布 ID 查询结果。已受理的发布会自动刷新约 5 分钟。'
      >
        <ReleaseLookup model={model} release={release} onLookup={track} />
        {model && release && (
          <ReleaseStatus
            key={`${model}:${release}`}
            model={model}
            release={release}
            onRollback={() => setRollback({ model, release })}
          />
        )}
      </SectionCard>
      {rollback && (
        <RollbackDialog
          {...rollback}
          onSubmitted={(id) => track(rollback.model, id)}
          onClose={() => setRollback(null)}
        />
      )}
    </PageLayout>
  )
}
