import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi } from '@/api'
import { Plus } from 'lucide-react'
import { type AdaptiveRouting, type CatalogModel } from '@/api/catalog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { SyncBadge } from '@/components/display/sync-badge'
import { TagList } from '@/components/display/tag-list'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, RowActions } from '@/components/resource-table'
import { optionLabel, routingStrategyOptions } from '@/features/shared/options'
import { ModelDialog } from './model-dialog'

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
          <Link to='/model-routes' className='underline'>
            待接入 · 配置路由
          </Link>
        ) : row.original.enabledRouteCount === undefined ? (
          '—'
        ) : (
          `${row.original.enabledRouteCount} 条启用路由`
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
                    to: '/route-releases',
                    search: { model: model.name },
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
            <Link to='/model-onboarding'>模型接入</Link>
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
        getRowId={(model) => model.name}
      />
      {creating && <ModelDialog onClose={() => setCreating(false)} />}
      {editing && (
        <ModelDialog model={editing} onClose={() => setEditing(null)} />
      )}
    </PageLayout>
  )
}
