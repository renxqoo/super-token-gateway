import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi } from '@/api'
import { Plus } from 'lucide-react'
import { type AdaptiveRouting, type CatalogModel } from '@/api/catalog'
import { billingUnitLabel } from '@/lib/money'
import { ratesToRows } from '@/lib/pricing'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { TagList } from '@/components/display/tag-list'
import { PageLayout } from '@/components/page/page-layout'
import {
  ResourceTable,
  RowActions,
  type FilterField,
} from '@/components/resource-table'
import { optionLabel, routingStrategyOptions } from '@/features/shared/options'
import { ModelDialog } from './model-dialog'

const filters: FilterField[] = [
  { key: 'search', label: '关键词（名称/模型/品牌）' },
  {
    key: 'is_public',
    label: '市场公开',
    options: [
      { value: 'true', label: '公开' },
      { value: 'false', label: '隐藏' },
    ],
  },
  {
    key: 'enabled',
    label: '启用状态',
    options: [
      { value: 'true', label: '启用' },
      { value: 'false', label: '停用' },
    ],
  },
]

function formatTokenBound(value: number) {
  if (value >= 1_000_000)
    return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`
  return String(value)
}

function adaptiveLabel(value: AdaptiveRouting) {
  if (value === false) return '已关闭'
  if (!value) return '平台默认'
  return value.mode === 'active' ? '已启用' : '仅观察'
}

export function ModelsPage() {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<CatalogModel | null>(null)

  const columns: ColumnDef<CatalogModel>[] = [
    { accessorKey: 'displayName', header: '显示名称' },
    {
      accessorKey: 'name',
      header: '模型名称',
      cell: ({ row }) => (
        <CopyableText value={row.original.name} label={row.original.name} />
      ),
    },
    { accessorKey: 'providerBrand', header: '品牌' },
    {
      id: 'specs',
      header: '上下文 / 输出',
      cell: ({ row }) =>
        `${formatTokenBound(row.original.contextLength)} / ${formatTokenBound(row.original.maxOutputTokens)}`,
    },
    {
      id: 'listPrice',
      header: '市场展示价',
      cell: ({ row }) => {
        const rows = row.original.listRates
          ? ratesToRows(row.original.listRates)
          : []
        const unit = billingUnitLabel(row.original.currency)
        if (rows.length === 0)
          return (
            <span className='text-xs text-muted-foreground'>
              {row.original.listPriceTemplateName ?? '—'}
            </span>
          )
        return (
          <div className='space-y-0.5 text-xs tabular-nums'>
            {row.original.listPriceTemplateName && (
              <div className='font-medium'>
                {row.original.listPriceTemplateName}
              </div>
            )}
            {rows.slice(0, 2).map((item) => (
              <div key={item.dimension} className='text-muted-foreground'>
                {item.dimension}：{item.price} {unit} / {item.per}
              </div>
            ))}
          </div>
        )
      },
    },
    {
      accessorKey: 'operations',
      header: '操作类型',
      cell: ({ row }) => <TagList values={row.original.operations} />,
    },
    {
      accessorKey: 'routingStrategy',
      header: '路由策略',
      cell: ({ row }) =>
        optionLabel(routingStrategyOptions, row.original.routingStrategy),
    },
    {
      accessorKey: 'adaptiveRouting',
      header: '自适应路由',
      cell: ({ row }) => adaptiveLabel(row.original.adaptiveRouting),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'enabledRouteCount',
      header: '路由配置',
      cell: ({ row }) =>
        !row.original.enabled ? (
          '模型已停用'
        ) : row.original.enabledRouteCount === 0 ? (
          <Link
            to='/models'
            search={{ tab: 'routes', model_name: row.original.name } as never}
            className='underline'
          >
            待接入 · 配置路由
          </Link>
        ) : row.original.enabledRouteCount === undefined ? (
          '—'
        ) : (
          <Link
            to='/models'
            search={{ tab: 'routes', model_name: row.original.name } as never}
            className='text-primary underline-offset-4 hover:underline'
          >
            {row.original.enabledRouteCount} 条启用路由
          </Link>
        ),
    },
    {
      accessorKey: 'isPublic',
      header: '市场',
      cell: ({ row }) =>
        row.original.isPublic
          ? row.original.enabledRouteCount === 0
            ? '待路由就绪后公开'
            : '公开'
          : '隐藏',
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
      cell: ({ row }) => {
        const model = row.original
        return (
          <RowActions
            actions={[
              {
                label: '编辑',
                disabled: !!model.pendingReleaseId,
                onSelect: () => setEditing(model),
              },
              {
                label: '调整流量',
                onSelect: () =>
                  void navigate({
                    to: '/models',
                    search: { tab: 'releases', model: model.name } as never,
                  }),
              },
            ]}
          />
        )
      },
    },
  ]

  return (
    <PageLayout
      title='模型'
      description='管理模型信息、市场展示价和路由策略。'
      actions={
        <>
          <Button variant='outline' asChild>
            <Link to='/models/onboarding'>模型接入</Link>
          </Button>
          <Button onClick={() => setCreating(true)}>
            <Plus /> 新建模型
          </Button>
        </>
      }
    >
      <ResourceTable
        resource='models'
        fetchPage={catalogApi.listModels}
        columns={columns}
        filters={filters}
        getRowId={(model) => model.name}
      />
      {creating && <ModelDialog onClose={() => setCreating(false)} />}
      {editing && (
        <ModelDialog model={editing} onClose={() => setEditing(null)} />
      )}
    </PageLayout>
  )
}
