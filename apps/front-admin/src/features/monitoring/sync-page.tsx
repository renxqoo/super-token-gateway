import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { catalogApi, enterpriseApi, monitoringApi } from '@/api'
import { RefreshCw } from 'lucide-react'
import {
  type PendingSyncEntityType,
  type PendingSyncItem,
} from '@/api/monitoring'
import { formatDateTime } from '@/lib/datetime'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CopyableText } from '@/components/display/copyable-text'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid, Pager } from '@/components/resource-table'

type ReconcileResult = { synced: number; failed: number }

const entityTypeLabels: Record<PendingSyncEntityType, string> = {
  organization: '组织',
  billing_account: '计费账户',
  upstream_account: '上游账户',
  channel: '渠道',
  model: '模型',
  route: '模型路由',
  pricing_template: '价格模板',
  pricing_override: '客户专属价',
  api_key: 'API Key',
  credit_policy: '信用策略',
}

const refresh = [
  'organization-sync',
  'pending-sync-items',
  'overview-action-items',
  'billing-accounts',
  'upstream-accounts',
  'channels',
  'models',
  'routes',
  'pricing-templates',
  'pricing-overrides',
]

const pendingColumns: ColumnDef<PendingSyncItem>[] = [
  {
    accessorKey: 'entity_type',
    header: '对象类型',
    cell: ({ row }) =>
      entityTypeLabels[row.original.entity_type] ?? row.original.entity_type,
  },
  { accessorKey: 'name', header: '对象名称' },
  {
    accessorKey: 'entity_id',
    header: '对象 ID',
    cell: ({ row }) => <CopyableText value={row.original.entity_id} />,
  },
  {
    accessorKey: 'sync_status',
    header: '同步状态',
    cell: ({ row }) => (
      <StatusBadge domain='sync' value={row.original.sync_status} />
    ),
  },
  {
    accessorKey: 'last_sync_error',
    header: '失败原因',
    cell: ({ row }) =>
      row.original.last_sync_error ? (
        <span className='block max-w-80 text-xs break-words whitespace-normal text-destructive'>
          {row.original.last_sync_error}
        </span>
      ) : (
        '—'
      ),
  },
  {
    accessorKey: 'updated_at',
    header: '最后更新时间',
    cell: ({ row }) => formatDateTime(row.original.updated_at),
  },
]

export function SyncPage() {
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState<ReconcileResult | null>(null)
  const [entityType, setEntityType] = useState('ALL')
  const [syncStatus, setSyncStatus] = useState('ALL')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const query = useQuery({
    queryKey: ['organization-sync', 'catalog'],
    queryFn: async () => {
      const [organization, catalog] = await Promise.all([
        enterpriseApi.getOrganizationSync(),
        enterpriseApi.getCatalogSync(),
      ])
      return { ...organization, catalog }
    },
    refetchInterval: 15_000,
  })
  const pendingQuery = useQuery({
    queryKey: ['pending-sync-items', entityType, syncStatus, page, pageSize],
    queryFn: () =>
      monitoringApi.getPendingSync({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(entityType !== 'ALL' ? { entity_type: entityType } : {}),
        ...(syncStatus !== 'ALL' ? { sync_status: syncStatus } : {}),
      }),
    refetchInterval: 15_000,
  })
  return (
    <PageLayout
      title='配置同步'
      description='对比 Console 与网关目录数量，查看所有待同步或同步失败的对象明细，并一键重试同步。'
      actions={
        <Button onClick={() => setConfirming(true)}>
          <RefreshCw /> 重新同步
        </Button>
      }
    >
      <QueryContent query={query}>
        {({ pending, catalog }) => (
          <div className='grid gap-3 sm:grid-cols-3'>
            {catalog?.stale && (
              <p role='alert' className='sm:col-span-3'>
                网关目录暂不可用，显示最近同步的数据。
              </p>
            )}
            <StatCard
              label='网关渠道'
              value={catalog?.counts?.channels ?? '—'}
              hint={`Console 管理目录 ${catalog?.local?.channels ?? '—'} 条`}
            />
            <StatCard
              label='网关路由'
              value={catalog?.counts?.routes ?? '—'}
              hint={`Console 管理目录 ${catalog?.local?.routes ?? '—'} 条，包含停用路由`}
            />
            <StatCard
              label='待同步到网关的组织'
              value={pending}
              hint='每 15 秒刷新一次'
            />
          </div>
        )}
      </QueryContent>
      {result && (
        <Alert variant={result.failed > 0 ? 'destructive' : 'default'}>
          <AlertTitle>
            {result.failed > 0 ? '部分配置同步失败' : '同步完成'}
          </AlertTitle>
          <AlertDescription>
            成功 {result.synced} 项，失败 {result.failed} 项。
          </AlertDescription>
        </Alert>
      )}
      <SectionCard
        title='待同步与失败对象明细'
        description='按失败优先展示当前尚未与网关达成一致的组织、账户、渠道、模型、路由、定价与密钥；未激活的个人懒同步账户不计入异常。'
        actions={
          <div className='flex flex-wrap items-center gap-2'>
            <Select
              value={entityType}
              onValueChange={(next) => {
                setEntityType(next)
                setPage(1)
              }}
            >
              <SelectTrigger
                size='sm'
                className='h-8 w-36'
                aria-label='对象类型'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='ALL'>全部类型</SelectItem>
                {Object.entries(entityTypeLabels).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={syncStatus}
              onValueChange={(next) => {
                setSyncStatus(next)
                setPage(1)
              }}
            >
              <SelectTrigger
                size='sm'
                className='h-8 w-32'
                aria-label='同步状态'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='ALL'>全部状态</SelectItem>
                <SelectItem value='FAILED'>同步失败</SelectItem>
                <SelectItem value='CONFLICT'>同步冲突</SelectItem>
                <SelectItem value='PENDING'>待同步</SelectItem>
              </SelectContent>
            </Select>
          </div>
        }
      >
        <QueryContent query={pendingQuery}>
          {({ items, total, failed_count, pending_count }) => (
            <div className='space-y-4'>
              <p className='text-xs text-muted-foreground'>
                筛选命中 {total} 项（全局失败/冲突 {failed_count} 项 · 待同步{' '}
                {pending_count} 项）
              </p>
              <DataGrid
                rows={items}
                columns={pendingColumns}
                getRowId={(item) => `${item.entity_type}:${item.entity_id}`}
                emptyText='所有配置均已与网关同步一致'
              />
              {total > 0 && (
                <Pager
                  page={page}
                  pageSize={pageSize}
                  hasNext={page * pageSize < total}
                  total={total}
                  onChange={(patch) => {
                    if (patch.pageSize !== undefined) {
                      setPageSize(patch.pageSize)
                      setPage(1)
                      return
                    }
                    setPage(patch.page ?? 1)
                  }}
                />
              )}
            </div>
          )}
        </QueryContent>
      </SectionCard>
      {confirming && (
        <ConfirmAction
          title='重新同步配置'
          description='将尚未同步或同步失败的配置重新发送到网关，可能会更改线上配置。'
          confirmText='开始同步'
          successText='同步已执行，请查看结果'
          refresh={refresh}
          onConfirm={async () => {
            const response = await catalogApi.reconcileSync()
            setResult(response.data)
            return response
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </PageLayout>
  )
}
