import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { releasesApi } from '@/api'
import {
  type ConfigReleaseHistoryItem,
  type ConfigReleaseKind,
} from '@/api/releases'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'

type ReleaseHistoryCardProps = {
  kind: ConfigReleaseKind
  modelName?: string
  title?: string
  description?: string
  onInspect?: (item: ConfigReleaseHistoryItem) => void
  onRollback?: (item: ConfigReleaseHistoryItem) => void
}

function AckSummaryCell({ item }: { item: ConfigReleaseHistoryItem }) {
  const {
    expected_count,
    applied_count,
    superseded_count,
    pending_count,
    offline_count,
  } = item.ack_summary
  const settled = applied_count + superseded_count
  if (expected_count === 0) {
    return <span className='text-xs text-muted-foreground'>无在线节点记录</span>
  }
  return (
    <div className='flex flex-wrap items-center gap-1.5 text-xs'>
      <Badge
        variant={
          pending_count === 0 && offline_count === 0 ? 'secondary' : 'outline'
        }
      >
        {settled}/{expected_count} 已确认
      </Badge>
      {pending_count > 0 && (
        <Badge variant='outline'>待生效 {pending_count}</Badge>
      )}
      {offline_count > 0 && (
        <Badge variant='destructive'>离线 {offline_count}</Badge>
      )}
    </div>
  )
}

export function ReleaseHistoryCard({
  kind,
  modelName,
  title = '发布历史',
  description = '按配置纪元倒序展示历史发布单与节点确认情况，支持一键查看详情或发起回滚。',
  onInspect,
  onRollback,
}: ReleaseHistoryCardProps) {
  const query = useQuery({
    queryKey: ['config-releases', kind, modelName ?? ''],
    queryFn: () =>
      releasesApi.listReleases({
        kind,
        ...(modelName ? { model_name: modelName } : {}),
        limit: 50,
        offset: 0,
      }),
  })

  const columns: ColumnDef<ConfigReleaseHistoryItem>[] = [
    {
      accessorKey: 'created_at',
      header: '发布时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: 'config_epoch',
      header: '配置纪元',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>#{row.original.config_epoch}</span>
      ),
    },
    ...(kind !== 'PLUGIN'
      ? [
          {
            accessorKey: 'model_name',
            header: '模型',
            cell: ({ row }) => row.original.model_name ?? '—',
          } satisfies ColumnDef<ConfigReleaseHistoryItem>,
        ]
      : []),
    {
      accessorKey: 'id',
      header: '发布 ID',
      cell: ({ row }) => (
        <div className='flex flex-wrap items-center gap-1.5'>
          <CopyableText value={row.original.id} />
          {row.original.rollback_of && <Badge variant='outline'>回滚单</Badge>}
        </div>
      ),
    },
    { accessorKey: 'actor', header: '操作人' },
    {
      id: 'ack',
      header: '节点确认',
      cell: ({ row }) => <AckSummaryCell item={row.original} />,
    },
    ...(onInspect || onRollback
      ? [
          {
            id: 'actions',
            header: '操作',
            cell: ({ row }) => (
              <div className='flex flex-wrap gap-1.5'>
                {onInspect && (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => onInspect(row.original)}
                  >
                    查看状态
                  </Button>
                )}
                {onRollback && (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => onRollback(row.original)}
                  >
                    回滚
                  </Button>
                )}
              </div>
            ),
          } satisfies ColumnDef<ConfigReleaseHistoryItem>,
        ]
      : []),
  ]

  return (
    <SectionCard
      title={title}
      description={description}
      actions={
        <Button
          size='sm'
          variant='outline'
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          刷新历史
        </Button>
      }
    >
      <QueryContent query={query}>
        {({ items, local_applied_epoch }) => (
          <div className='space-y-3'>
            {local_applied_epoch !== undefined && (
              <p className='text-xs text-muted-foreground'>
                当前网关已生效纪元：#{local_applied_epoch}
              </p>
            )}
            <DataGrid
              rows={items}
              columns={columns}
              getRowId={(item) => item.id}
              emptyText='暂无发布记录'
            />
          </div>
        )}
      </QueryContent>
    </SectionCard>
  )
}
