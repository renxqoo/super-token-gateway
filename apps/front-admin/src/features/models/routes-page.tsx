import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi } from '@/api'
import { Plus } from 'lucide-react'
import { type ModelRoute } from '@/api/catalog'
import { ratesToRows } from '@/lib/pricing'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { TagList } from '@/components/display/tag-list'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { ChannelFilter, ModelFilter } from '@/features/shared/entity-filter'
import { ChannelName } from '@/features/shared/entity-name'
import { RouteDialog } from './route-dialog'

const filters: FilterField[] = [
  { key: 'search', label: '关键词' },
  { key: 'model_name', label: '筛选模型', control: ModelFilter },
  { key: 'channel_id', label: '筛选渠道', control: ChannelFilter },
  {
    key: 'enabled',
    label: '启用状态',
    options: [
      { value: 'true', label: '启用' },
      { value: 'false', label: '停用' },
    ],
  },
]

function RoutePrice({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ['price-version', id],
    queryFn: () => catalogApi.getPriceVersion(id),
  })
  return (
    <div className='space-y-1'>
      <CopyableText value={id} />
      <QueryContent query={query}>
        {(price) => (
          <>
            <div>
              {price.templateName ?? '网关价格版本'} · {price.currency}
            </div>
            {ratesToRows(price.rates).map((row) => (
              <div key={row.dimension}>
                {row.price} {price.currency} / {row.per} {row.dimension}
              </div>
            ))}
            {price.pricing_spec && (
              <details>
                <summary>计费规则</summary>
                <JsonView value={price.pricing_spec} />
              </details>
            )}
          </>
        )}
      </QueryContent>
    </div>
  )
}

function RouteDetails({ route }: { route: ModelRoute }) {
  return (
    <>
      <DetailList
        items={[
          { label: '路由 ID', value: <CopyableText value={route.id} /> },
          { label: '渠道', value: <ChannelName id={route.channelId} /> },
          {
            label: '客户价格版本',
            value: <RoutePrice id={route.billingPriceId} />,
          },
          {
            label: '上游成本版本',
            value: <RoutePrice id={route.costVersionId} />,
          },
          {
            label: '进行中的发布',
            value: <CopyableText value={route.pendingReleaseId} />,
          },
        ]}
      />
      {[
        { title: '请求参数策略', value: route.requestPolicy },
        { title: '重试策略', value: route.retryPolicy },
        { title: '适配器覆盖配置', value: route.adapterOverrides },
      ].map(({ title, value }) => (
        <div key={title} className='space-y-2'>
          <h3 className='font-medium'>{title}</h3>
          <JsonView value={value} />
        </div>
      ))}
    </>
  )
}

export function ModelRoutesPage() {
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ModelRoute | null>(null)
  const [detail, setDetail] = useState<ModelRoute | null>(null)

  const columns: ColumnDef<ModelRoute>[] = [
    { accessorKey: 'modelName', header: '模型' },
    {
      accessorKey: 'channelId',
      header: '渠道',
      cell: ({ row }) =>
        row.original.channelName ?? <ChannelName id={row.original.channelId} />,
    },
    { accessorKey: 'upstreamModel', header: '上游模型' },
    {
      id: 'pricingTemplates',
      header: '售价 / 成本模板',
      cell: ({ row }) => (
        <div className='space-y-0.5 text-xs'>
          <div>
            售价：
            {row.original.billingTemplateName ?? (
              <span className='font-mono text-muted-foreground'>
                {row.original.billingPriceId.slice(0, 8)}
              </span>
            )}
          </div>
          <div className='text-muted-foreground'>
            成本：
            {row.original.costTemplateName ?? (
              <span className='font-mono'>
                {row.original.costVersionId.slice(0, 8)}
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      accessorKey: 'effectiveOperations',
      header: '生效 API',
      cell: ({ row }) => (
        <div className='space-y-1'>
          <span className='text-xs text-muted-foreground'>
            {row.original.operationAllowlist === null ? '继承模型' : '显式限制'}
          </span>
          <TagList values={row.original.effectiveOperations ?? []} />
        </div>
      ),
    },
    { accessorKey: 'priority', header: '优先级' },
    { accessorKey: 'weight', header: '权重' },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'syncStatus',
      header: '同步',
      cell: ({ row }) => (
        <div className='space-y-1'>
          <SyncBadge row={row.original} />
          {row.original.pendingReleaseId && (
            <Badge variant='outline'>发布中</Badge>
          )}
        </div>
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <RowActions
          actions={[
            { label: '查看详情', onSelect: () => setDetail(row.original) },
            {
              label: '编辑',
              disabled: !!row.original.pendingReleaseId,
              onSelect: () => setEditing(row.original),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='模型路由'
      description='将模型连接到上游渠道，并设置价格、优先级和权重。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新建路由
        </Button>
      }
    >
      <ResourceTable
        resource='routes'
        fetchPage={catalogApi.listRoutes}
        columns={columns}
        filters={filters}
        getRowId={(route) => route.id}
      />
      {creating && <RouteDialog onClose={() => setCreating(false)} />}
      {editing && (
        <RouteDialog route={editing} onClose={() => setEditing(null)} />
      )}
      <DetailSheet
        open={!!detail}
        title='路由详情'
        description={detail?.modelName}
        onClose={() => setDetail(null)}
      >
        {detail && <RouteDetails route={detail} />}
      </DetailSheet>
    </PageLayout>
  )
}
